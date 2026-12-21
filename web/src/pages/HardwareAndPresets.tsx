import { useEffect, useState } from "react";
import {
  getHardware,
  testHardwareEncoder,
  getPresets,
  createPreset,
  updatePreset,
  deletePreset,
  restoreDefaultPresets,
  type HardwareReport,
  type Preset,
  type HwAccelType,
} from "../api/client";
import {
  IconRefresh,
  IconPlus,
  IconCpu,
  IconBolt,
  IconCheck,
  IconClose,
  IconEdit,
} from "../components/Icons";

// "eng, jpn" or "eng jpn" -> ["eng", "jpn"]
function parseLanguages(text: string): string[] {
  return text.split(/[,\s]+/).map((part) => part.trim().toLowerCase()).filter(Boolean);
}

const PLAYBACK_HELP: Record<NonNullable<Preset["playbackDevice"]>, string> = {
  any: "Pick the player this library is watched on to re-encode files it can't direct-play. Fire TV Stick 4K Max and sticks from 2023 on play AV1, so they need no setting.",
  "nvidia-shield": "AV1, 10-bit VP9 and 10-bit H.264 files are re-encoded so the Shield can direct-play them, even if the file gets larger.",
  "fire-tv-stick-4k": "AV1 files are re-encoded so the stick can direct-play them, even if the file gets larger.",
  "fire-tv-stick-hd": "AV1, 10-bit H.264 and anything above 1080p is re-encoded at up to 1080p so the stick can direct-play it, even if the file gets larger.",
};

export function HardwareAndPresets() {
  const [hardware, setHardware] = useState<HardwareReport | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [testingEncoder, setTestingEncoder] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; speedMultiplier?: number }>>({});
  
  const [editingPreset, setEditingPreset] = useState<Preset | null>(null);
  const [isNewPreset, setIsNewPreset] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && editingPreset) {
        setEditingPreset(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [editingPreset]);

  function loadAll() {
    getHardware().then(setHardware).catch((err) => setError(String(err)));
    getPresets().then(setPresets).catch((err) => setError(String(err)));
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleTestEncoder(encoderId: string) {
    setTestingEncoder(encoderId);
    setError(null);
    try {
      const res = await testHardwareEncoder(encoderId);
      setTestResults((prev) => ({ ...prev, [encoderId]: { ok: res.ok, speedMultiplier: res.speedMultiplier } }));
      if (res.ok) {
        setSuccessMsg(`Encoder "${encoderId}" verified successfully (${res.speedMultiplier ? `${res.speedMultiplier.toFixed(1)}x speed` : "Ready"})!`);
      } else {
        setError(`Encoder "${encoderId}" failed test encode.`);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setTestingEncoder(null);
    }
  }

  async function handleRefreshHardware() {
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await getHardware(true);
      setHardware(res);
      setSuccessMsg("Hardware re-probed successfully!");
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleRestoreDefaults() {
    if (!window.confirm("Restore all built-in default presets (YouTube/Web, Jellyfin Direct-Play, Emby Direct-Play, Plex Universal, Anime, Max Savings, 4K HDR)? Custom presets will be preserved.")) return;
    setError(null);
    try {
      const res = await restoreDefaultPresets();
      setPresets(res);
      setSuccessMsg("Default presets restored successfully!");
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleSavePreset(e: React.FormEvent) {
    e.preventDefault();
    if (!editingPreset) return;

    setError(null);
    try {
      if (isNewPreset) {
        await createPreset(editingPreset);
        setSuccessMsg(`Preset "${editingPreset.name}" created!`);
      } else {
        await updatePreset(editingPreset.id, editingPreset);
        setSuccessMsg(`Preset "${editingPreset.name}" updated!`);
      }
      setEditingPreset(null);
      getPresets().then(setPresets);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleDeletePreset(id: string) {
    if (!window.confirm("Are you sure you want to delete this preset?")) return;
    setError(null);
    try {
      await deletePreset(id);
      setSuccessMsg("Preset deleted.");
      getPresets().then(setPresets);
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <div className="main-content">
      <div className="page-header">
        <div>
          <h1 className="page-title">Hardware Acceleration & Presets</h1>
          <p className="page-subtitle">
            Inspect detected GPU hardware, benchmark video encoders, and configure optimization presets.
          </p>
        </div>

        <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
          <button className="btn btn-secondary" onClick={handleRefreshHardware}>
            <IconRefresh size={14} />
            <span>Re-probe Hardware</span>
          </button>
          <button className="btn btn-secondary" onClick={handleRestoreDefaults} title="Restore all built-in standard presets">
            <span>Restore Defaults</span>
          </button>
          <button
            className="btn btn-primary"
            onClick={() => {
              setEditingPreset({
                id: `preset-${Date.now().toString().slice(-4)}`,
                name: "Custom Preset",
                mediaKind: "video",
                targetCodec: "hevc",
                targetContainer: "mkv",
                crf: 24,
                hwaccel: "auto",
                bitDepth: 10,
                preserveHdr: true,
                audioMode: "copy",
                subtitleMode: "copy",
                minSavingsPercent: 20,
                minFileSizeMb: 500,
                skipAlreadyTarget: true,
              });
              setIsNewPreset(true);
            }}
          >
            <IconPlus size={14} />
            <span>New Video Preset</span>
          </button>
          <button
            className="btn btn-primary"
            onClick={() => {
              setEditingPreset({
                id: `music-preset-${Date.now().toString().slice(-4)}`,
                name: "Custom Music Preset",
                mediaKind: "audio",
                targetCodec: "hevc",
                targetContainer: "mkv",
                crf: 24,
                hwaccel: "auto",
                targetAudioCodec: "opus",
                targetAudioBitrateKbps: 160,
                onlyIfLosslessSource: true,
                minSavingsPercent: 30,
                minFileSizeMb: 5,
                skipAlreadyTarget: true,
              });
              setIsNewPreset(true);
            }}
          >
            <IconPlus size={14} />
            <span>New Music Preset</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="alert alert-error">
          <IconClose size={16} />
          <span>{error}</span>
        </div>
      )}
      {successMsg && (
        <div className="alert alert-success">
          <IconCheck size={16} />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Hardware Acceleration Section */}
      <div className="card" style={{ marginBottom: "2rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1.25rem" }}>
          <div>
            <h2 style={{ fontSize: "1.25rem", fontWeight: 700, display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <IconCpu size={20} color="var(--accent-primary)" />
              <span>Detected GPU & Hardware Transcoders</span>
            </h2>
            <div style={{ color: "var(--text-muted)", fontSize: "0.88rem", marginTop: "0.2rem" }}>
              Shrinkarr probes OS devices and runs micro-benchmarks against available FFmpeg hardware encoders.
            </div>
          </div>
          {hardware && (
            <span className="badge badge-codec-hevc">
              {hardware.os}
            </span>
          )}
        </div>

        {hardware && (
          <div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "1rem", marginBottom: "1.5rem" }}>
              {hardware.gpus.map((gpu) => (
                <div
                  key={gpu.name}
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    padding: "1rem",
                    borderRadius: "var(--radius-md)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <div style={{ fontSize: "0.8rem", color: "var(--accent-primary)", fontWeight: 700, textTransform: "uppercase" }}>
                    {gpu.vendor.toUpperCase()} GPU
                  </div>
                  <div style={{ fontSize: "1.05rem", fontWeight: 700, color: "var(--text-main)", marginTop: "0.2rem" }}>
                    {gpu.name}
                  </div>
                  {gpu.driverVersion && (
                    <div style={{ fontSize: "0.78rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                      Driver: {gpu.driverVersion}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <h3 style={{ fontSize: "1rem", fontWeight: 700, marginBottom: "0.75rem", color: "var(--text-muted)" }}>
              Verified Encoder Modules
            </h3>

            <div className="table-container">
              <table>
                <thead>
                  <tr>
                    <th>Encoder</th>
                    <th>Type</th>
                    <th>Codec Target</th>
                    <th>Status / Verification</th>
                    <th style={{ textAlign: "right" }}>Benchmark Action</th>
                  </tr>
                </thead>
                <tbody>
                  {hardware.encoders.map((enc) => {
                    const test = testResults[enc.id];
                    return (
                      <tr key={enc.id}>
                        <td>
                          <div style={{ fontWeight: 600 }}>{enc.name}</div>
                          <div style={{ fontSize: "0.78rem", color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
                            {enc.id}
                          </div>
                        </td>
                        <td>
                          <span className="badge badge-res">
                            {enc.hwaccelType.toUpperCase()}
                          </span>
                        </td>
                        <td>
                          <span className="badge badge-codec-hevc">
                            {enc.codec.toUpperCase()}
                          </span>
                        </td>
                        <td>
                          {testingEncoder === enc.id ? (
                            <span style={{ color: "var(--accent-primary)", fontSize: "0.85rem", display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
                              <span className="spinner" style={{ width: 14, height: 14 }} /> Running benchmark…
                            </span>
                          ) : test ? (
                            test.ok ? (
                              <span style={{ color: "var(--accent-emerald)", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: "0.3rem" }}>
                                <IconCheck size={14} /> Verified {test.speedMultiplier ? `(${test.speedMultiplier.toFixed(1)}x speed)` : ""}
                              </span>
                            ) : (
                              <span style={{ color: "var(--accent-rose)", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: "0.3rem" }}>
                                <IconClose size={14} /> Failed
                              </span>
                            )
                          ) : (
                            <span style={{ color: "var(--text-dim)" }}>Untested</span>
                          )}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            className="btn btn-secondary btn-sm"
                            disabled={testingEncoder === enc.id}
                            onClick={() => handleTestEncoder(enc.id)}
                          >
                            <IconBolt size={13} />
                            <span>{testingEncoder === enc.id ? "Benchmarking..." : "Test Encode"}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Presets Management Section */}
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1.25rem" }}>
          <div>
            <h2 style={{ fontSize: "1.35rem", fontWeight: 700 }}>Compression & Encoding Presets</h2>
            <div style={{ color: "var(--text-muted)", fontSize: "0.88rem" }}>
              Define default CRF target qualities, codec preferences, and minimum savings gates for your libraries.
            </div>
          </div>
        </div>

        <div className="grid-2">
          {presets.map((preset) => (
            <div key={preset.id} className="card" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "0.75rem" }}>
                  <div>
                    <h3 style={{ fontSize: "1.15rem", fontWeight: 700, color: "var(--text-main)" }}>{preset.name}</h3>
                    <div style={{ fontSize: "0.8rem", color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>ID: {preset.id}</div>
                  </div>
                  {preset.mediaKind === "audio" ? (
                    <span className="badge badge-res">
                      {(preset.targetAudioCodec ?? "opus").toUpperCase()} • {preset.targetAudioBitrateKbps ?? 160}k
                    </span>
                  ) : (
                    <span className={`badge ${preset.targetCodec === "hevc" ? "badge-codec-hevc" : preset.targetCodec === "av1" ? "badge-codec-av1" : "badge-codec-h264"}`}>
                      {preset.targetCodec.toUpperCase()} • {preset.targetContainer.toUpperCase()}
                    </span>
                  )}
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem", margin: "1rem 0", fontSize: "0.85rem", fontVariantNumeric: "tabular-nums" }}>
                  {preset.mediaKind === "audio" ? (
                    <>
                      <div>
                        <span style={{ color: "var(--text-muted)" }}>Target Codec:</span>{" "}
                        <strong>{(preset.targetAudioCodec ?? "opus").toUpperCase()}</strong>
                      </div>
                      <div>
                        <span style={{ color: "var(--text-muted)" }}>Target Bitrate:</span>{" "}
                        <strong>{preset.targetAudioBitrateKbps ?? 160}k</strong>
                      </div>
                      <div>
                        <span style={{ color: "var(--text-muted)" }}>Lossless Sources Only:</span>{" "}
                        <strong>{preset.onlyIfLosslessSource ?? true ? "Yes" : "No"}</strong>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <span style={{ color: "var(--text-muted)" }}>CRF / Quality:</span>{" "}
                        <strong>{preset.crf}</strong>
                      </div>
                      <div>
                        <span style={{ color: "var(--text-muted)" }}>Hardware Mode:</span>{" "}
                        <strong>{preset.hwaccel.toUpperCase()}</strong>
                      </div>
                      <div>
                        <span style={{ color: "var(--text-muted)" }}>Bit Depth:</span>{" "}
                        <strong>{preset.bitDepth ?? 10}-bit</strong>
                      </div>
                      <div>
                        <span style={{ color: "var(--text-muted)" }}>Audio Mode:</span>{" "}
                        <strong>{preset.audioMode?.toUpperCase() ?? "COPY"}</strong>
                      </div>
                    </>
                  )}
                  <div>
                    <span style={{ color: "var(--text-muted)" }}>Min Savings:</span>{" "}
                    <strong>{preset.minSavingsPercent}%</strong>
                  </div>
                  <div>
                    <span style={{ color: "var(--text-muted)" }}>Min File Size:</span>{" "}
                    <strong>{preset.minFileSizeMb ?? 500} MB</strong>
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", gap: "0.5rem", borderTop: "1px solid var(--border)", paddingTop: "0.75rem", marginTop: "0.5rem" }}>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setEditingPreset(preset);
                    setIsNewPreset(false);
                  }}
                >
                  <IconEdit size={13} />
                  <span>Edit Preset</span>
                </button>
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() => handleDeletePreset(preset.id)}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Preset Edit Modal */}
      {editingPreset && (
        <div className="modal-overlay" onClick={() => setEditingPreset(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                <IconEdit size={18} />
                <span>
                  {isNewPreset
                    ? editingPreset.mediaKind === "audio" ? "New Music Preset" : "New Video Preset"
                    : "Edit Preset"}
                </span>
              </h3>
              <button className="btn btn-secondary btn-sm" onClick={() => setEditingPreset(null)} aria-label="Close modal">
                <IconClose size={14} />
              </button>
            </div>

            <form onSubmit={handleSavePreset}>
              <div className="form-group">
                <label className="form-label">Preset Name</label>
                <input
                  className="form-input"
                  value={editingPreset.name}
                  onChange={(e) => setEditingPreset({ ...editingPreset, name: e.target.value })}
                  required
                />
              </div>

              {editingPreset.mediaKind === "audio" ? (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                    <div className="form-group">
                      <label className="form-label">Target Audio Codec</label>
                      <select
                        className="form-select"
                        value={editingPreset.targetAudioCodec ?? "opus"}
                        onChange={(e) => setEditingPreset({ ...editingPreset, targetAudioCodec: e.target.value as "opus" | "aac" | "mp3" | "flac" })}
                      >
                        <option value="opus">Opus (Best size/quality ratio)</option>
                        <option value="aac">AAC (Max compatibility)</option>
                        <option value="mp3">MP3 (Legacy device compatibility)</option>
                        <option value="flac">FLAC (Lossless, smaller than WAV only)</option>
                      </select>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Target Bitrate (kbps)</label>
                      <input
                        type="number"
                        className="form-input"
                        value={editingPreset.targetAudioBitrateKbps ?? 160}
                        min={32}
                        max={960}
                        disabled={editingPreset.targetAudioCodec === "flac"}
                        onChange={(e) => setEditingPreset({ ...editingPreset, targetAudioBitrateKbps: Number(e.target.value) })}
                      />
                      <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                        Ignored for FLAC (lossless, no bitrate target). 128-192k is transparent for most listeners on Opus.
                      </div>
                    </div>
                  </div>

                  <div className="form-group" style={{ marginTop: "0.5rem" }}>
                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "0.75rem",
                        cursor: "pointer",
                        padding: "0.75rem 1rem",
                        backgroundColor: "var(--bg-surface)",
                        borderRadius: "var(--radius-md)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: "1.2rem", height: "1.2rem", accentColor: "var(--accent-emerald)" }}
                        checked={editingPreset.onlyIfLosslessSource ?? true}
                        onChange={(e) => setEditingPreset({ ...editingPreset, onlyIfLosslessSource: e.target.checked })}
                      />
                      <div>
                        <strong style={{ color: "var(--accent-emerald)", fontSize: "0.92rem" }}>
                          Only transcode lossless sources (FLAC/ALAC/WAV/...)
                        </strong>
                        <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                          Leaves already-lossy files (MP3/AAC/Opus) untouched to avoid generational quality loss.
                        </div>
                      </div>
                    </label>
                  </div>
                </>
              ) : (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                    <div className="form-group">
                      <label className="form-label">Target Codec</label>
                      <select
                        className="form-select"
                        value={editingPreset.targetCodec}
                        onChange={(e) => {
                          const targetCodec = e.target.value as "hevc" | "av1" | "h264";
                          // None of the listed players decode AV1, so that pairing isn't allowed.
                          const playbackDevice = targetCodec === "av1" ? "any" : editingPreset.playbackDevice;
                          setEditingPreset({ ...editingPreset, targetCodec, playbackDevice });
                        }}
                      >
                        <option value="hevc">HEVC (H.265)</option>
                        <option value="av1">AV1 (Next-Gen)</option>
                        <option value="h264">H.264 / AVC</option>
                      </select>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Hardware Acceleration</label>
                      <select
                        className="form-select"
                        value={editingPreset.hwaccel}
                        onChange={(e) => setEditingPreset({ ...editingPreset, hwaccel: e.target.value as HwAccelType })}
                      >
                        <option value="auto">Auto (Best Available Hardware)</option>
                        <option value="amf">AMD AMF</option>
                        <option value="qsv">Intel QuickSync (QSV)</option>
                        <option value="nvenc">NVIDIA NVENC</option>
                        <option value="vaapi">Linux VAAPI</option>
                        <option value="videotoolbox">Apple VideoToolbox</option>
                        <option value="cpu">Software / CPU Only</option>
                      </select>
                    </div>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                    <div className="form-group">
                      <label className="form-label">Quality CRF / QP (0-51)</label>
                      <input
                        type="number"
                        className="form-input"
                        value={editingPreset.crf}
                        min={0}
                        max={51}
                        onChange={(e) => setEditingPreset({ ...editingPreset, crf: Number(e.target.value) })}
                        required
                      />
                      <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                        Lower = higher quality (20-24 recommended for HEVC, 26-28 for AV1)
                      </div>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Bit Depth</label>
                      <select
                        className="form-select"
                        value={editingPreset.bitDepth ?? 10}
                        onChange={(e) => setEditingPreset({ ...editingPreset, bitDepth: Number(e.target.value) as 8 | 10 })}
                      >
                        <option value={10}>10-bit (Recommended for HDR/HEVC/AV1)</option>
                        <option value={8}>8-bit (Standard SDR)</option>
                      </select>
                    </div>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                    <div className="form-group">
                      <label className="form-label">Audio Handling</label>
                      <select
                        className="form-select"
                        value={editingPreset.audioMode ?? "copy"}
                        onChange={(e) => setEditingPreset({ ...editingPreset, audioMode: e.target.value as NonNullable<Preset["audioMode"]> })}
                      >
                        <option value="copy">Copy Original Streams (Passthrough)</option>
                        <option value="aac">Re-encode to AAC Stereo/5.1 (Direct-play safe)</option>
                        <option value="ac3">Re-encode to AC3 (Surround compatible)</option>
                        <option value="eac3">Re-encode to EAC3 (Dolby Digital Plus)</option>
                        <option value="opus">Re-encode to Opus (Maximum efficiency)</option>
                        <option value="smart">Smart (Re-encode lossless audio to AAC, copy the rest)</option>
                      </select>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Maximum Resolution</label>
                      <select
                        className="form-select"
                        value={editingPreset.maxResolution ?? "none"}
                        onChange={(e) => setEditingPreset({ ...editingPreset, maxResolution: e.target.value as NonNullable<Preset["maxResolution"]> })}
                      >
                        <option value="none">Keep original resolution</option>
                        <option value="2160p">Scale down to 4K (2160p)</option>
                        <option value="1440p">Scale down to 1440p</option>
                        <option value="1080p">Scale down to 1080p</option>
                        <option value="720p">Scale down to 720p</option>
                        <option value="480p">Scale down to 480p</option>
                      </select>
                      <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                        Larger videos are re-encoded at this size, even if already in the target codec
                      </div>
                    </div>
                  </div>

                  <div className="form-group">
                    <label className="form-label">Plays On</label>
                    <select
                      className="form-select"
                      value={editingPreset.playbackDevice ?? "any"}
                      onChange={(e) => setEditingPreset({ ...editingPreset, playbackDevice: e.target.value as NonNullable<Preset["playbackDevice"]> })}
                    >
                      <option value="any">Any device</option>
                      <option value="nvidia-shield" disabled={editingPreset.targetCodec === "av1"}>NVIDIA Shield TV</option>
                      <option value="fire-tv-stick-4k" disabled={editingPreset.targetCodec === "av1"}>Fire TV Stick 4K (2018)</option>
                      <option value="fire-tv-stick-hd" disabled={editingPreset.targetCodec === "av1"}>Fire TV Stick, Lite or HD (2020-2024)</option>
                    </select>
                    <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                      {PLAYBACK_HELP[editingPreset.playbackDevice ?? "any"]}
                    </div>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                    <div className="form-group">
                      <label className="form-label">Keep Audio Languages</label>
                      <input
                        key={`${editingPreset.id}-audio-langs`}
                        className="form-input"
                        placeholder="All languages"
                        defaultValue={(editingPreset.keepAudioLanguages ?? []).join(", ")}
                        onChange={(e) => setEditingPreset({ ...editingPreset, keepAudioLanguages: parseLanguages(e.target.value) })}
                      />
                      <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                        For example, “original, eng”. “Original” is the language Sonarr or Radarr lists for the title. Untagged tracks are always kept, and if nothing matches, all audio is kept.
                      </div>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Keep Subtitle Languages</label>
                      <input
                        key={`${editingPreset.id}-sub-langs`}
                        className="form-input"
                        placeholder="All languages"
                        defaultValue={(editingPreset.keepSubtitleLanguages ?? []).join(", ")}
                        onChange={(e) => setEditingPreset({ ...editingPreset, keepSubtitleLanguages: parseLanguages(e.target.value) })}
                      />
                      <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                        For example, “eng”. Untagged subtitle tracks are always kept.
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(11rem, 1fr))", gap: "1rem" }}>
                    <div className="form-group">
                      <label className="form-label">Audio per Language</label>
                      <input
                        type="number"
                        className="form-input"
                        value={editingPreset.maxAudioTracksPerLanguage ?? 0}
                        min={0}
                        max={10}
                        onChange={(e) => setEditingPreset({ ...editingPreset, maxAudioTracksPerLanguage: Number(e.target.value) })}
                      />
                      <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                        0 keeps every track
                      </div>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Audio Track to Keep</label>
                      <select
                        className="form-select"
                        value={editingPreset.audioTrackPreference ?? "quality"}
                        onChange={(e) => setEditingPreset({ ...editingPreset, audioTrackPreference: e.target.value as "quality" | "size" })}
                      >
                        <option value="quality">Best quality</option>
                        <option value="size">Smallest size</option>
                      </select>
                      <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                        Best quality favors more channels and lossless codecs
                      </div>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Subtitles per Language</label>
                      <input
                        type="number"
                        className="form-input"
                        value={editingPreset.maxSubtitleTracksPerLanguage ?? 0}
                        min={0}
                        max={10}
                        onChange={(e) => setEditingPreset({ ...editingPreset, maxSubtitleTracksPerLanguage: Number(e.target.value) })}
                      />
                      <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                        0 keeps every track. Forced subtitles don’t count.
                      </div>
                    </div>
                  </div>

                  <OptionCheckbox
                    checked={editingPreset.removeCommentaryTracks ?? false}
                    onChange={(checked) => setEditingPreset({ ...editingPreset, removeCommentaryTracks: checked })}
                    title="Remove commentary tracks"
                    description="Drops audio and subtitle tracks flagged or titled as commentary."
                  />

                  <OptionCheckbox
                    checked={editingPreset.removeHearingImpairedSubtitles ?? false}
                    onChange={(checked) => setEditingPreset({ ...editingPreset, removeHearingImpairedSubtitles: checked })}
                    title="Remove SDH subtitles"
                    description="Drops hearing-impaired subtitles when a regular subtitle in the same language is kept."
                  />

                  <OptionCheckbox
                    checked={editingPreset.reorderTracks ?? false}
                    onChange={(checked) => setEditingPreset({ ...editingPreset, reorderTracks: checked })}
                    title="Sort tracks by language order"
                    description="Puts tracks in the order of the language lists above and makes the first audio track the default."
                  />

                  <OptionCheckbox
                    checked={editingPreset.cleanTrackNames ?? false}
                    onChange={(checked) => setEditingPreset({ ...editingPreset, cleanTrackNames: checked })}
                    title="Clean up track names"
                    description={'Clears names that only repeat the codec, channels or language, such as "English DTS-HD MA 5.1". Names like "Commentary" or "Signs & Songs" stay.'}
                  />

                  <div className="form-group">
                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "0.75rem",
                        cursor: "pointer",
                        padding: "0.75rem 1rem",
                        backgroundColor: "var(--bg-surface)",
                        borderRadius: "var(--radius-md)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: "1.2rem", height: "1.2rem", accentColor: "var(--accent-primary)" }}
                        checked={editingPreset.addStereoAudio ?? false}
                        onChange={(e) => setEditingPreset({ ...editingPreset, addStereoAudio: e.target.checked })}
                      />
                      <div>
                        <strong style={{ fontSize: "0.92rem" }}>Add a stereo track to surround-only files</strong>
                        <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                          Adds an AAC 2.0 downmix so TVs and phones can direct-play without the media server converting audio.
                        </div>
                      </div>
                    </label>
                  </div>

                  <div className="form-group">
                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "0.75rem",
                        cursor: "pointer",
                        padding: "0.75rem 1rem",
                        backgroundColor: "var(--bg-surface)",
                        borderRadius: "var(--radius-md)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: "1.2rem", height: "1.2rem", accentColor: "var(--accent-primary)" }}
                        checked={editingPreset.normalizeAudio ?? false}
                        onChange={(e) => setEditingPreset({ ...editingPreset, normalizeAudio: e.target.checked })}
                      />
                      <div>
                        <strong style={{ fontSize: "0.92rem" }}>Normalize audio loudness (EBU R128)</strong>
                        <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                          Applies loudnorm when audio is re-encoded so quiet dialogue and loud action scenes stay balanced.
                        </div>
                      </div>
                    </label>
                  </div>

                  <div className="form-group">
                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "0.75rem",
                        cursor: "pointer",
                        padding: "0.75rem 1rem",
                        backgroundColor: "var(--bg-surface)",
                        borderRadius: "var(--radius-md)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: "1.2rem", height: "1.2rem", accentColor: "var(--accent-primary)" }}
                        checked={editingPreset.extractSubtitles ?? false}
                        onChange={(e) => setEditingPreset({ ...editingPreset, extractSubtitles: e.target.checked })}
                      />
                      <div>
                        <strong style={{ fontSize: "0.92rem" }}>Extract text subtitles to sidecar files</strong>
                        <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                          Saves embedded SRT, ASS, and VTT subtitles next to the media file before replacing the original.
                        </div>
                      </div>
                    </label>
                  </div>

                  <div className="form-group">
                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "0.75rem",
                        cursor: "pointer",
                        padding: "0.75rem 1rem",
                        backgroundColor: "var(--bg-surface)",
                        borderRadius: "var(--radius-md)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      <input
                        type="checkbox"
                        style={{ width: "1.2rem", height: "1.2rem", accentColor: "var(--accent-primary)" }}
                        checked={editingPreset.remuxWhenVideoIsFine ?? true}
                        onChange={(e) => setEditingPreset({ ...editingPreset, remuxWhenVideoIsFine: e.target.checked })}
                      />
                      <div>
                        <strong style={{ fontSize: "0.92rem" }}>Fix files without re-encoding them</strong>
                        <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                          When the video is already efficient, still remux files that need the track settings above or sit in an old container (AVI, WMV, MPEG-TS). Remuxing copies the video, so it takes seconds and loses no quality. Files below the minimum file size are left alone.
                        </div>
                      </div>
                    </label>
                  </div>

                  <OptionCheckbox
                    checked={editingPreset.remuxOnly ?? false}
                    onChange={(checked) => setEditingPreset({ ...editingPreset, remuxOnly: checked })}
                    title="Only clean up tracks, never re-encode"
                    description="Copies the video and only rewrites the tracks, when the settings above or an old container call for it. Codec, quality and hardware settings don’t apply."
                  />
                </>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
                <div className="form-group">
                  <label className="form-label">Minimum Savings Threshold (%)</label>
                  <input
                    type="number"
                    className="form-input"
                    value={editingPreset.minSavingsPercent}
                    min={0}
                    max={100}
                    onChange={(e) => setEditingPreset({ ...editingPreset, minSavingsPercent: Number(e.target.value) })}
                    required
                  />
                  <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                    Skip transcoding if projected savings are below this %
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label">Minimum File Size (MB)</label>
                  <input
                    type="number"
                    className="form-input"
                    value={editingPreset.minFileSizeMb ?? 500}
                    min={0}
                    onChange={(e) => setEditingPreset({ ...editingPreset, minFileSizeMb: Number(e.target.value) })}
                    required
                  />
                  <div style={{ fontSize: "0.75rem", color: "var(--text-dim)", marginTop: "0.2rem" }}>
                    Skip files smaller than this size (MB)
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.75rem", marginTop: "1.5rem" }}>
                <button type="button" className="btn btn-secondary" onClick={() => setEditingPreset(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Preset
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function OptionCheckbox({ checked, onChange, title, description }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  title: string;
  description: string;
}) {
  return (
    <div className="form-group">
      <label
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
          cursor: "pointer",
          padding: "0.75rem 1rem",
          backgroundColor: "var(--bg-surface)",
          borderRadius: "var(--radius-md)",
          border: "1px solid var(--border)",
        }}
      >
        <input
          type="checkbox"
          style={{ width: "1.2rem", height: "1.2rem", accentColor: "var(--accent-primary)" }}
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <div>
          <strong style={{ fontSize: "0.92rem" }}>{title}</strong>
          <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>{description}</div>
        </div>
      </label>
    </div>
  );
}
