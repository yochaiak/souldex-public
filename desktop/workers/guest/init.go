// PID 1 of the ephemeral Linux guest. No disk, host directories or NIC.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const maxPacket = 2 << 20
const maxOutput = 128 << 10

type Request struct {
	Files  map[string]string `json:"files"`
	Entry  string            `json:"entry"`
	CPUMS  int               `json:"cpu_ms"`
	WallMS int               `json:"wall_ms"`
}

type Result struct {
	Error   string `json:"error,omitempty"`
	Output  []byte `json:"out,omitempty"`
	UserCPU int64  `json:"guest_cpu_us"`
	Peak    int64  `json:"guest_peak_kib"`
}

func rawConsole() error {
	var t syscall.Termios
	_, _, x := syscall.Syscall(syscall.SYS_IOCTL, 0, syscall.TCGETS, uintptr(unsafe.Pointer(&t)))
	if x != 0 {
		return x
	}
	t.Iflag, t.Lflag, t.Oflag = 0, 0, 0
	t.Cc[syscall.VMIN], t.Cc[syscall.VTIME] = 1, 0
	_, _, x = syscall.Syscall(syscall.SYS_IOCTL, 0, syscall.TCSETS, uintptr(unsafe.Pointer(&t)))
	if x != 0 {
		return x
	}
	return nil
}

func main() {
	var result Result
	if err := run(&result); err != nil {
		result.Error = err.Error()
		result.Output = nil
	}
	frame, _ := json.Marshal(result)
	fmt.Fprintf(os.Stdout, "SDX1 %s\n", frame)
	time.Sleep(250 * time.Millisecond)
	syscall.Reboot(syscall.LINUX_REBOOT_CMD_POWER_OFF)
	for {
		time.Sleep(time.Hour)
	}
}

var path = regexp.MustCompile(`^([a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]+(\.[a-zA-Z0-9_-]+)*\.(ts|mjs|js|mts|json)$`)

func run(result *Result) error {
	if err := rawConsole(); err != nil {
		return fmt.Errorf("console setup: %w", err)
	}
	fmt.Println("SDX1 ready")
	// An ASCII hex prefix avoids hvc0 interpreting binary 0x0f as SysRq.
	var prefix [8]byte
	if _, err := io.ReadFull(os.Stdin, prefix[:]); err != nil {
		return fmt.Errorf("packet header")
	}
	size, err := strconv.ParseUint(string(prefix[:]), 16, 32)
	if err != nil || size > maxPacket || size == 0 {
		return fmt.Errorf("packet size")
	}
	data := make([]byte, size)
	if _, err := io.ReadFull(os.Stdin, data); err != nil {
		return fmt.Errorf("incomplete packet")
	}
	var req Request
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil || decoder.Decode(&struct{}{}) != io.EOF || len(req.Files) > 64 || req.Files[req.Entry] == "" {
		return fmt.Errorf("packet shape")
	}
	for k, v := range req.Files {
		if len(k) > 180 || !path.MatchString(k) || strings.Contains(k, "node_modules") || strings.HasSuffix(k, "package.json") || strings.HasSuffix(k, "tsconfig.json") {
			return fmt.Errorf("forbidden path")
		}
		dst := "/work/" + k
		if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
			return err
		}
		if err := os.WriteFile(dst, []byte(v), 0444); err != nil {
			return err
		}
	}
	if req.CPUMS == 0 {
		req.CPUMS = 10000
	}
	if req.WallMS == 0 {
		req.WallMS = 30000
	}
	if req.CPUMS < 1 || req.CPUMS > 30000 || req.WallMS < 1 || req.WallMS > 60000 {
		return fmt.Errorf("invalid quota")
	}
	flags := uintptr(syscall.MS_NOSUID | syscall.MS_NODEV | syscall.MS_NOEXEC)
	if err := syscall.Mount("tmpfs", "/tmp", "tmpfs", flags, "size=256m,mode=1777,nr_inodes=4096"); err != nil {
		return fmt.Errorf("tmpfs: %w", err)
	}
	if err := syscall.Mount("proc", "/proc", "proc", flags|syscall.MS_RDONLY, "hidepid=2"); err != nil {
		return fmt.Errorf("proc: %w", err)
	}
	if err := syscall.Mount("cgroup2", "/sys/fs/cgroup", "cgroup2", flags, ""); err != nil {
		return fmt.Errorf("cgroup: %w", err)
	}
	cg := "/sys/fs/cgroup"
	if err := os.WriteFile(cg+"/cgroup.subtree_control", []byte("+pids +memory +cpu"), 0600); err != nil {
		return fmt.Errorf("controllers: %w", err)
	}
	cg += "/job"
	if err := os.Mkdir(cg, 0755); err != nil {
		return err
	}
	for name, v := range map[string]string{"memory.max": "1342177280", "pids.max": "64", "cpu.max": "200000 100000"} {
		if err := os.WriteFile(cg+"/"+name, []byte(v), 0600); err != nil {
			return err
		}
	}
	handle, err := os.Open(cg)
	if err != nil {
		return err
	}
	defer handle.Close()
	if _, _, x := syscall.Syscall(syscall.SYS_PRCTL, 38, 1, 0); x != 0 {
		return x
	}
	for res, n := range map[int]uint64{syscall.RLIMIT_CORE: 0, syscall.RLIMIT_NOFILE: 128, syscall.RLIMIT_FSIZE: 64 << 20, syscall.RLIMIT_CPU: uint64((req.CPUMS + 999) / 1000)} {
		if err := syscall.Setrlimit(res, &syscall.Rlimit{Cur: n, Max: n}); err != nil {
			return err
		}
	}
	cmd := exec.Command("/bin/node", "--max-old-space-size=512", "--import", "tsx", "/work/"+req.Entry)
	cmd.Env = []string{"PATH=/bin", "HOME=/tmp", "TMPDIR=/tmp", "LANG=C.UTF-8", "TSX_DISABLE_CACHE=1", "GOMAXPROCS=2", "TZ=UTC", "ESBUILD_BINARY_PATH=/node_modules/@esbuild/linux-arm64/bin/esbuild"}
	cmd.Dir = "/work"
	cmd.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: 65534, Gid: 65534}, Setpgid: true, UseCgroupFD: true, CgroupFD: int(handle.Fd())}
	excess := make(chan struct{}, 2)
	output, errors := &bounded{limit: maxOutput, overflow: excess}, &bounded{limit: 8 << 10, overflow: excess}
	cmd.Stdout = output
	cmd.Stderr = errors
	cmd.WaitDelay = 200 * time.Millisecond
	// Include kernel boot and PID 1 setup in the guest budget.
	bootCPU := guestUsage()
	if bootCPU < 0 {
		return fmt.Errorf("missing guest metrics")
	}
	if bootCPU >= int64(req.CPUMS)*1000 {
		result.UserCPU = bootCPU
		return fmt.Errorf("cpu limit")
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start: %w", err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	timeout := time.NewTimer(time.Duration(req.WallMS) * time.Millisecond)
	defer timeout.Stop()
	var cause error
	defer func() {
		_ = os.WriteFile(cg+"/cgroup.kill", []byte("1"), 0600)
		result.UserCPU = spentCPU(cg, bootCPU)
		result.Peak = number(cg+"/memory.peak") / 1024
		if result.UserCPU < 0 || result.UserCPU > int64(req.CPUMS)*1000 {
			result.Output = nil
			result.Error = "cpu limit"
		}
	}()
	for {
		select {
		case <-excess:
			return fmt.Errorf("output limit")
		case <-timeout.C:
			return fmt.Errorf("wall limit")
		case <-ticker.C:
			spent := spentCPU(cg, bootCPU)
			if spent < 0 || spent > int64(req.CPUMS)*1000 {
				return fmt.Errorf("cpu limit")
			}
		case cause = <-done:
			if cause != nil {
				return fmt.Errorf("node: %w", cause)
			}
			spent := spentCPU(cg, bootCPU)
			if spent < 0 || spent > int64(req.CPUMS)*1000 {
				return fmt.Errorf("cpu limit")
			}
			if number(cg+"/memory.peak") <= 0 {
				return fmt.Errorf("missing memory metrics")
			}
			body := bytes.TrimSpace(output.buf.Bytes())
			if output.capped || errors.capped || bytes.ContainsAny(body, "\r\n") || !json.Valid(body) {
				return fmt.Errorf("invalid job output")
			}
			result.Output = body
			return nil
		}
	}
}

// Linux /proc/stat reports aggregate guest CPU in USER_HZ (100 on
// this pinned ARM64 kernel). The cgroup measures the workload at higher
// resolution. The two counters overlap. Charge the larger estimate once.
func guestUsage() int64 {
	data, err := os.ReadFile("/proc/stat")
	if err != nil {
		return -1
	}
	var user, nice, system, idle, wait, irq, softIRQ int64
	if _, err = fmt.Sscanf(string(data), "cpu %d %d %d %d %d %d %d", &user, &nice, &system, &idle, &wait, &irq, &softIRQ); err != nil {
		return -1
	}
	return (user + nice + system + irq + softIRQ) * 10000
}
func spentCPU(cg string, boot int64) int64 {
	work, all := cpuUsage(cg), guestUsage()
	if work < 0 || all < 0 {
		return -1
	}
	return max(work+boot, all)
}

func number(file string) int64 {
	b, e := os.ReadFile(file)
	if e != nil {
		return -1
	}
	n, e := strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64)
	if e != nil {
		return -1
	}
	return n
}
func cpuUsage(cg string) int64 {
	b, e := os.ReadFile(cg + "/cpu.stat")
	if e != nil {
		return -1
	}
	var n int64
	if _, e = fmt.Sscanf(string(b), "usage_usec %d", &n); e != nil {
		return -1
	}
	return n
}

type bounded struct {
	buf bytes.Buffer
	sync.Mutex
	limit    int
	overflow chan struct{}
	capped   bool
}

func (b *bounded) Write(p []byte) (int, error) {
	b.Lock()
	defer b.Unlock()
	if b.buf.Len()+len(p) > b.limit {
		if !b.capped {
			b.capped = true
			b.overflow <- struct{}{}
		}
		return len(p), nil
	}
	return b.buf.Write(p)
}
