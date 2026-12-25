# Using local models and speech

Open **Local models** in the chat toolbar. SOULDEX lists compatible models on this Mac, their sizes and context limits. Choose **Test & use** for a specific model, or **Test and choose automatically** for the recommended order. Selection requires the local file integrity check and a completed inference request. A successful probe establishes that the model responded. Future answers still require verification. **Cancel test** stops the current test without selecting another model or changing the previous selection.

## What chat needs

A chat needs a model and Ollama, the program that runs it. SOULDEX accepts exactly one version of Ollama, 0.30.10, and checks it before it starts a model.

The setup kit brings this version along, so you have nothing to install. `setup` fetches it once from Homebrew's public package store on `ghcr.io`: 16.2 MB, with a fixed address, size and checksum, under the [MIT License](https://github.com/ollama/ollama/blob/v0.30.10/LICENSE). Three files become part of the installed app: the program, its helper `llama-server` and the license. Every version of SOULDEX has its own copy. The app checks all three files. If one is missing or was changed, no model starts and **Local models** says what to do: close SOULDEX and run `./SOULDEX.command setup` again. Your chats and models stay.

An Ollama that you installed yourself is not needed, not used and not changed, whatever its version is. Both keep their chat models in `~/.ollama/models`, so each can use what the other one downloaded.

This Ollama is made for macOS 26 and newer. The table check and the invoice example need neither Ollama nor a model.

### A build without the setup kit

A build from source has no Ollama of its own. It uses `/opt/homebrew/bin/ollama`, or `/usr/local/bin/ollama` if there is none in Homebrew's folder, and only if this is the program of Homebrew's package 0.30.10 for macOS 26 (SHA-256 `7a5af6d99326bc535752cf9690f743f096f1320847e5ae653cabf5a77bf23bfb`). If you have it, `brew pin ollama` keeps it. `brew install ollama` now installs a newer version, which SOULDEX refuses. On a Mac without Homebrew's Ollama you can fetch the same package that the kit uses:

```sh
token=$(curl -fsS 'https://ghcr.io/token?scope=repository:homebrew/core/ollama:pull' |
  python3.11 -c 'import json, sys; print(json.load(sys.stdin)["token"])')
curl -fL -H "Authorization: Bearer $token" -o ollama-0.30.10.tar.gz \
  https://ghcr.io/v2/homebrew/core/ollama/blobs/sha256:8be18b8df1f51d2542310b278a96eb3bfc7cefa3aca7542b5b20e3021d3dcc22
echo '8be18b8df1f51d2542310b278a96eb3bfc7cefa3aca7542b5b20e3021d3dcc22  ollama-0.30.10.tar.gz' | shasum -a 256 -c &&
  sudo mkdir -p /usr/local/bin /usr/local/ollama-0.30.10 &&
  sudo tar -xzf ollama-0.30.10.tar.gz -C /usr/local/ollama-0.30.10 --strip-components 2 &&
  sudo ln -s /usr/local/ollama-0.30.10/libexec/ollama /usr/local/bin/ollama
```

Keep it outside your home folder. A model cannot read anything there.

## Two models for chat

SOULDEX can download two chat models. Nothing is downloaded, replaced or selected until you choose it.

| | Small model, Qwen3 4B Instruct (`qwen3:4b-instruct`) | Larger model, Gemma 4 12B (`gemma4:12b`) |
| --- | --- | --- |
| Good for | Quick answers, English | Hebrew |
| Download | 2.5 GB | 8.0 GB |
| Memory while writing | about 4 GB | about 9 GB |
| Time for a letter | about 7 seconds | about half a minute |
| Mac | any supported Mac | 24 GB of memory or more |

The times were measured on a Mac with an M4 Pro chip and 24 GB of memory. On a Mac with slower memory, a letter from the larger model can take a few minutes. SOULDEX keeps waiting while the model writes. It stops a model that has gone silent. It also stops the model when memory runs out and stays that way for 15 seconds.

Hebrew from the small model often needs rewriting. The larger model writes much better Hebrew. In a blind test with 12 Hebrew texts from each, 8 of the larger model and 4 of the small one were good, and 2 and 8 were not usable. Read a letter before you send it, whichever model wrote it.

**Recommended** marks the model for this Mac and for the language of the menus: the larger one in Hebrew from 24 GB of memory, otherwise the small one. Below 24 GB the larger model is not offered. If it is installed there anyway, you can still test and use it, and SOULDEX never picks it by itself.

The model that you tested and selected stays in use for new conversations, after a restart and after an update, as long as it is installed. A conversation keeps its model, also when memory is tight. **Test and choose automatically** starts with the recommended model and continues with the other installed ones. Model quality and reply latency require separate evaluation.

**Import** shows the pack size, a working memory estimate, license information and source references. It opens a local file or folder chooser only after the review. The copy requires a matching pinned digest, sufficient free space and 20 GiB (21.5 GB) left over. No model downloads start automatically. The manager checks existing files and never overwrites a conflicting pack.

**Download** starts one of the two chat models. Its card shows the size, the free space that is needed, the exact number of bytes, the SHA-256 digest, the source and the license. Both are published under Apache 2.0. macOS then asks once more, with the size, and nothing is transferred before you approve it there. Name, address, size and digest are fixed in the app. The fixed registry and delivery host receive the model request only, and nothing from your conversations or files.

On the internal disk, a download needs its own size and the 20 GiB (21.5 GB) that always stay free. SOULDEX does not copy the finished files a second time. If your Ollama models are on another volume, a temporary second copy is needed, and the number on the card includes it. Keep the window open during a download. Closing it, **Cancel download** or a lost connection stops the transfer. The next approval continues where it stopped. **Delete what has arrived…** on the card removes a stopped download instead. An update of SOULDEX takes a stopped download along, and a backup does not contain it. Every file is hashed before the model is installed, and a chat uses it only after a separate **Test & use**.

The app that the setup kit opens stays offline. It looks nothing up on the web. A model that you start here and approve in the macOS dialog is the one thing it can fetch, for chat or for speech.

If you fetch a model again while SOULDEX is open, for example with `ollama pull`, its files are read once more. The same content stays usable without a restart. Changed content is refused until you open SOULDEX again.

Short knowledge-library answers have a dedicated structured inference operation. The prompt contains the authored question and currently authorized notes only, with no other conversation context. On the exact Gemma 12B pack and compatible 24 GiB Mac, the CPU route uses a 2,048-token context and a 256-token response allowance, refuses oversized input, checks process-group memory and retires the process. Larger eligible models and hardware can use up to 1,024 response tokens with an appropriate context. Unverified synthesis falls back to the matching notes. If local search expansion is interrupted by resource pressure, the app uses the authorized literal matches without attempting another model load for that question.

Numeric citations also preserve recognized measurement units, currencies, rates and qualifiers such as minimum, maximum and approximation. This includes equivalent English and Hebrew expressions. A clipped quote that removes a recognized bound or unit cannot substantiate a figure. Unsupported synthesis falls back to the original accessible notes.

Before starting search-term inference, library requests check whether the project has any currently authorized notes. An empty library returns immediately without loading a model. Access is checked again when the actual results are selected and when an answer is saved.

For transcription, the approved multilingual Whisper small weights and a compatible local Homebrew whisper-cli are required. In Local models, use the speech test to check the installation. **Transcribe recording** in the chat toolbar can select an audio file directly, checking the model and runtime during actual transcription. Choose **Import…** for the speech pack to review the license, download size and working memory estimate. You can choose a local copy or select **Review download…** and approve the exact pack in the macOS dialog. The [published model digest](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small.bin) must match. Transfers use a fixed HTTPS source and a restricted set of [Hugging Face delivery hosts](https://huggingface.co/docs/hub/main/models-downloading). No recording, prompt or account credential is sent. A cancelled or interrupted transfer can resume from private staging after a fresh approval. The app never installs the speech executable.

Choose one M4A, MP3, AAC, FLAC, WAV, AIFF, MP4, MOV or M4V recording, up to 256 MiB and 15 minutes. A local sandbox converts the selected recording to a temporary mono 16-bit 16 kHz WAV. Video recordings use the first audio track through the installed Homebrew FFmpeg. Time ranges refer to its decoded audio. A missing audio track, failed decode, exceeded limit or changed file stops the request before inference. The temporary copy is removed after use.

When a recording has a transcript with matching time ranges, choose **Browse by time**. Search for a phrase or enter a time such as `02:15`. Move between matches, copy a passage or copy the transcript with estimated times. The read-aloud control uses a system voice. If the ranges overlap, exceed the recording length or disagree with the transcript, only the full text appears. This view does not identify individual speakers.

Choose **Use transcript as message** to append recognized words to the conversation draft for review, or **Attach transcript to conversation** to add a text attachment with verified matching time ranges when available. Both actions preserve any existing draft. You can edit the message or ask for a summary and action items before choosing to send it.

With the verified speech executable and pack available, **Transcribe recording → Record microphone** requests microphone permission and records a clip of up to 60 seconds. **Stop & transcribe** releases the input and transfers mono PCM to the private native speech worker. **Discard recording** stops the input or pending worker. Closing the window also stops the capture and requests worker cancellation. The temporary WAV and speech output are removed after normal completion or cancellation. Only text explicitly added to the conversation can enter its journal. On this Mac the WebKit local worklet, Chromium capture with a synthesized microphone, and native WAV and worker cancellation checks passed. Physical microphone capture on this Mac still depends on the operating-system permission.

The 0.58 compatibility check uses the installed Homebrew Whisper.cpp 1.9.6 and verified multilingual small pack. The offline sandbox validates and admits the signed local GGML CPU and BLAS modules required by the current Homebrew distribution. The real synthetic English audio and Hebrew video paths completed in 9.556 and 12.086 seconds respectively, including the native model-worker call. Both retained the tested quantity and meeting time and produced matching timestamp cues. The Hebrew action phrase contained a recognition error. Review text before attaching it or asking for a meeting summary.

An attached transcript with validated cues retains their estimated start and end times. In the conversation, ask what was said at a specific timestamp, request action items or a summary, and open a cited passage. The source viewer supports text search after reopening. The model receives only the selected transcript excerpts and their time ranges. Long recordings require multiple passages to cover the complete content. Speaker identities require separate evidence.

A copy on an external APFS or HFS+ volume with ownership enabled can become the active speech model. The original stays on this Mac for recovery, so switching does not free internal storage. The model grant checks volume and folder identity. Transcription does not move recordings to the external disk.

Use **Read aloud** on a completed message to speak its visible prose using the installed English and Hebrew system voices. Press Escape or the stop button to cancel. This action omits fenced code and link destinations. No microphone access is needed.



Model packs, images and native runtimes are outside this source release. Review source, version, size, terms and required disk space before any separate download. Keep local-only mode enabled for the reconciliation walkthrough.
