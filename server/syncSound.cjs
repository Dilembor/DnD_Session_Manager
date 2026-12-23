const { execFile } = require("node:child_process");
const path = require("node:path");

// Short, low-level sine chime with a soft attack and a smooth fade to silence.
function chime() {
  const rate = 22050;
  const frames = Math.round(rate * 0.32);
  const wave = Buffer.alloc(44 + frames * 2);
  wave.write("RIFF");
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(rate, 24);
  wave.writeUInt32LE(rate * 2, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write("data", 36);
  wave.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) {
    const t = i / rate;
    const phase = 2 * Math.PI * 523.25 * t;
    const envelope = Math.min(1, t / 0.018) * (1 - i / frames) ** 2;
    const sample = Math.sin(phase) + 0.18 * Math.sin(phase * 1.5);
    wave.writeInt16LE(Math.round(3200 * envelope * sample), 44 + i * 2);
  }
  return wave;
}

// A local player also works after the browser tab has closed.
function playSyncSound() {
  if (process.platform !== "win32" || process.env.DND_SYNC_SOUND === "0") return;
  const executable = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference='Stop'",
    "$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())",
    "$stream=[IO.MemoryStream]::new($bytes)",
    "$player=[System.Media.SoundPlayer]::new($stream)",
    "$player.Load()",
    "$player.PlaySync()"
  ].join("; ");
  return new Promise(resolve=>{
  const player = execFile(executable, ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 5000 }, error => {
      if (error) console.warn("Sync sound unavailable:", error.message);
      resolve(!error);
    });
  player.stdin.on("error", () => {}); // Player may have closed before receiving audio.
  player.stdin.end(chime().toString("base64"));
  });
}

module.exports = { playSyncSound };
