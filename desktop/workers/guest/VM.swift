import Foundation
import Virtualization
import Darwin

// A single request creates a single short-lived VM. The child sees only the
// framed request. No writable disk, directory share, NIC, keyboard or vsock.
let startTime = DispatchTime.now().uptimeNanoseconds
let packetLimit = 2 << 20
let resultLimit = 128 << 10
let serialLimit = 200 << 10

struct Receipt: Decodable {
    let guest_cpu_us: Int
    let guest_peak_kib: Int
    let out: Data?
    let error: String?
}

func finish(_ failure: String?, _ receipt: Receipt? = nil) -> Never {
    var metadata: [String:Any] = [
        "guest_cpu_us":receipt?.guest_cpu_us ?? -1,
        "guest_peak_kib":receipt?.guest_peak_kib ?? -1,
        "wall_us":(DispatchTime.now().uptimeNanoseconds - startTime) / 1000
    ]
    if let failure { metadata["error"] = failure }
    let data = try! JSONSerialization.data(withJSONObject:metadata, options:.sortedKeys)
    FileHandle.standardError.write(data + Data([10]))
    if failure == nil, let body = receipt?.out {
        FileHandle.standardOutput.write(body + Data([10]))
        exit(0)
    }
    exit(1)
}

final class Session: NSObject, VZVirtualMachineDelegate {
    let input = Pipe()
    let output = Pipe()
    var stream = Data()
    var total = 0
    var sent = false
    var finished = false
    var vm: VZVirtualMachine!
    var receipt: Receipt?
    var request: [String:Any] = [:]

    func boot() throws {
        let kernel = URL(fileURLWithPath:".local/vmlinux")
        let boot = VZLinuxBootLoader(kernelURL:kernel)
        boot.initialRamdiskURL = URL(fileURLWithPath:".local/boot.cpio")
        boot.commandLine = "console=hvc0 quiet loglevel=0 panic=0 rdinit=/init reboot=k random.trust_cpu=on"
        let configuration = VZVirtualMachineConfiguration()
        configuration.bootLoader = boot
        configuration.cpuCount = 2
        configuration.memorySize = 2 << 30
        configuration.networkDevices = []
        configuration.directorySharingDevices = []
        configuration.storageDevices = []
        configuration.socketDevices = []
        configuration.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
        let port = VZVirtioConsoleDeviceSerialPortConfiguration()
        port.attachment = VZFileHandleSerialPortAttachment(
            fileHandleForReading:input.fileHandleForReading,
            fileHandleForWriting:output.fileHandleForWriting)
        configuration.serialPorts = [port]
        try configuration.validate()
        vm = VZVirtualMachine(configuration:configuration)
        vm.delegate = self
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            DispatchQueue.main.async { self?.receive(chunk) }
        }
        vm.start { result in
            if case .failure(let error) = result { finish("VM start: " + error.localizedDescription) }
        }
    }

    func receive(_ chunk:Data) {
        total += chunk.count
        guard total <= serialLimit else { finish("serial limit") }
        stream.append(chunk)
        while let eol = stream.firstIndex(of:10) {
            let row = Data(stream[stream.startIndex..<eol])
            stream.removeSubrange(...eol)
            if !sent {
                guard row == Data("SDX1 ready".utf8) else {
                    if row.starts(with: Data("SDX1 {".utf8)),
                       let r = try? JSONDecoder().decode(Receipt.self,from:Data(row.dropFirst(5))) {
                        finish(r.error ?? "unexpected response")
                    }
                    continue
                }
                sent = true
                let handle = input.fileHandleForWriting
                // Reserve a little time for PID 1 to report usage and shut down.
                let elapsed = Int((DispatchTime.now().uptimeNanoseconds - startTime) / 1_000_000)
                var job = request
                job["wall_ms"] = max(1, deadline - elapsed - 300)
                guard let body = try? JSONSerialization.data(withJSONObject:job, options:[.withoutEscapingSlashes]),
                      body.count <= packetLimit else { finish("packet too large") }
                // hvc0 can consume a binary 0x0f length byte as SysRq before
                // the raw tty sees it. JSON and this prefix are control-safe.
                let length = String(format:"%08x", UInt32(body.count))
                let payload = Data(length.utf8) + body
                DispatchQueue.global().async {
                    do { try handle.write(contentsOf:payload) }
                    catch { finish("request transport") }
                }
                continue
            }
            guard !finished, row.starts(with:Data("SDX1 {".utf8)),
                  let r = try? JSONDecoder().decode(Receipt.self,from:Data(row.dropFirst(5)))
            else { finish("invalid frame") }
            finished = true
            receipt = r
            guard r.error == nil else { finish(r.error, r) }
            guard let body = r.out, body.count <= resultLimit,
                  r.guest_cpu_us > 0, r.guest_peak_kib > 0,
                  (try? JSONSerialization.jsonObject(with:body,options:[.fragmentsAllowed])) != nil
            else { finish("invalid result",r) }
            vm.stop { error in
                if error != nil { finish("VM stop", r) }
                finish(nil,r)
            }
        }
    }

    func guestDidStop(_ virtualMachine:VZVirtualMachine) {
        if finished { finish(receipt?.error,receipt) }
        finish("guest stopped early")
    }

    func virtualMachine(_ virtualMachine:VZVirtualMachine,didStopWithError error:Error) {
        finish("guest stopped: " + error.localizedDescription)
    }
}

guard VZVirtualMachine.isSupported else { finish("Apple Virtualization unavailable") }
var payload = Data()
while payload.count <= packetLimit {
    let b = FileHandle.standardInput.readData(ofLength:65536)
    if b.isEmpty { break }
    payload.append(b)
}
guard payload.count <= packetLimit, let request = try? JSONSerialization.jsonObject(with:payload) as? [String:Any],
      let _ = request["files"] as? [String:String], let _ = request["entry"] as? String
else { finish("invalid packet") }
let deadline = request["wall_ms"] as? Int ?? 30000
guard deadline > 0 && deadline <= 60000 else { finish("wall quota") }
let cpu = request["cpu_ms"] as? Int ?? 10000
guard cpu > 0 && cpu <= 30000 else { finish("cpu quota") }
let session = Session()
session.request = request
DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(deadline)) {
    finish(session.sent ? "guest wall limit" : "boot wall limit")
}
do { try session.boot() }
catch { finish("VM config: " + error.localizedDescription) }
dispatchMain()
