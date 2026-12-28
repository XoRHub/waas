// Package waasagent is the contract between the waas-agent (which
// serves it), the operator (which injects the sidecar next to kasmvnc
// desktops and, when their template declares it, vnc ones) and wwt
// (which proxies the browser to it behind the policy gate). The three live in separate Go modules, so the port, env and
// route names are kept here once instead of three literals that drift.
// It also holds the kasmvnc session-liveness timing that wwt and the
// api-server must agree on.
package waasagent

import "time"

// Port is the sidecar's fixed listen port: plain HTTP inside the pod
// network, the same posture as the kasmvnc hop, whose self-signed
// certificate wwt does not verify: pod-to-pod, behind the namespace
// NetworkPolicy.
const Port int32 = 4800

// PortName names the port on the sidecar container and the workspace
// Service. Prefixed: the protocol port names are the admin's (a template
// may declare a protocol called "files"), and the guacd PulseAudio port
// is "audio". Kept as the files name when the audio routes joined: the
// port is the same, renaming it would only churn every Service.
const PortName = "waas-files"

// ContainerName names the sidecar in the workspace pod. Reserved: no
// template container may take it.
const ContainerName = "waas-agent"

// LegacyKasmVNCContainerName is what v0.8.0 named the same sidecar next
// to a kasmvnc desktop (same port, routes and credential). A desktop
// started by that version keeps it until its pod restarts, so it still
// counts as the agent for kasmvnc, and stays reserved for as long.
const LegacyKasmVNCContainerName = "kasmvnc-sidecar"

// EnvPassword is the kasmweb images' own password variable. The sidecar
// accepts the exact Basic pair wwt already injects for KasmVNC
// (kasm_user:$VNC_PW), so the existing per-workspace Secret is the only
// credential — nothing new to generate or rotate. Next to a vnc
// desktop the operator sets it from the desktop's session password
// (WAAS_DESKTOP_PASSWORD), which wwt resolves for those sessions.
const EnvPassword = "VNC_PW"

// EnvMaxUploadBytes caps one upload request's body; absent, the sidecar
// applies DefaultMaxUploadBytes.
const EnvMaxUploadBytes = "WAAS_AGENT_MAX_UPLOAD_BYTES"

// EnvFilesOnly, set to "true", has the sidecar serve the file routes
// alone: no PulseAudio daemon, no audio routes. For the desktops whose
// sound guacd carries (vnc).
const EnvFilesOnly = "WAAS_AGENT_FILES_ONLY"

// DefaultMaxUploadBytes is 1 GiB.
const DefaultMaxUploadBytes int64 = 1 << 30

// Routes, relative to the sidecar's root. wwt serves them to the browser
// under /p/agent/{sessionID}/waas/… (the file routes alone for a vnc
// session, whose sound guacd carries) and gates each on the connection
// token:
// the file routes on its file-transfer grant (list: upload or download,
// download, upload), the audio WebSockets on its audio grant (playback,
// microphone).
const (
	PathList     = "/files"
	PathDownload = "/files/download"
	PathUpload   = "/files/upload"
	PathAudio    = "/audio"
	PathMic      = "/mic"
)

// Session liveness, shared by wwt (which heartbeats) and the api-server
// (whose SessionSweeper ends the session): while a kasmvnc desktop stream
// is open, wwt stamps the session every HeartbeatInterval, from whichever
// replica holds the stream; once no stamp is younger than ReconnectGrace,
// the session ends. The grace is what lets KasmVNC's own auto-reconnect
// survive a network blip (an ended session answers 409), and it spans
// several heartbeats so one lost request never ends a live session.
const (
	HeartbeatInterval = 10 * time.Second
	ReconnectGrace    = 30 * time.Second
)

// DefaultUploadDir is where uploads land when the request names no
// directory — the kasmweb convention (their own upload service writes to
// ~/Uploads).
const DefaultUploadDir = "Uploads"

// Sidecar resource shape, the defaults a template's agent.resources is
// merged over (the CRD type's EffectiveResources, the one computation the
// pod spec, the quota math and admission read, so they can't drift
// apart). Every
// container needs an explicit CPU limit once a policy's
// limits.aggregate renders a namespace ResourceQuota with limits.cpu —
// Kubernetes otherwise rejects the whole pod ("must specify limits.cpu
// for: waas-agent"), which kept every non-admin kasmvnc workspace
// Provisioning. 500m comfortably covers one streamed upload plus the
// daemon serving up to 4 concurrent audio connections (parec and a copy
// loop each — not compute-heavy) with headroom to spare.
const (
	CPURequest    = "20m"
	MemoryRequest = "32Mi"
	CPULimit      = "500m"
	MemoryLimit   = "128Mi"
)

// PulseDir is the pod-local emptyDir the operator mounts in BOTH the
// desktop and the sidecar: the sidecar's PulseAudio daemon listens on
// PulseSocket there and reads the microphone from PulseMicFIFO; the
// desktop's clients reach it through EnvPulseServer=PulseServer (an
// operator-owned env, refused in templates like the side-service
// toggles). Same uid in both containers, so no permission dance.
const (
	PulseDir     = "/run/waas-pulse"
	PulseSocket  = PulseDir + "/native"
	PulseMicFIFO = PulseDir + "/mic.fifo"
	// PulseSink/PulseSource are the daemon's only devices: a null sink
	// whose monitor the /audio route streams, and the pipe source the
	// /mic route feeds. Both are the defaults, so unconfigured desktop
	// apps land on them.
	PulseSink      = "waas_out"
	PulseSource    = "waas_mic"
	EnvPulseServer = "PULSE_SERVER"
	PulseServer    = "unix:" + PulseSocket
)

// Audio wire format on the /audio and /mic WebSockets: raw PCM, signed
// 16-bit little-endian, 48 kHz, in binary frames of AudioFrameMillis.
// Playback is stereo, the microphone mono.
// ponytail: raw PCM (≈1.5 Mbit/s out, ≈0.77 Mbit/s in); Opus when the
// bandwidth matters more than the zero-dependency path.
const (
	AudioRate        = 48000
	AudioChannels    = 2
	MicChannels      = 1
	AudioFrameMillis = 20
)
