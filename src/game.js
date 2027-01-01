// Figures out which game you were in when a clip was saved (foreground window's process).
//
// Anti-cheat safety: this must never request access to a game's memory. (PowerShell's
// Get-Process .Path does, so it is not used.) Games with strict anti-cheat are recognised by
// process name alone and never opened at all. For anything else we ask only for the file name,
// with PROCESS_QUERY_LIMITED_INFORMATION, the same minimal right Task Manager uses.
const { execFile } = require('child_process');

// process name (lowercase) -> game name. These processes are never opened.
const PROTECTED = {
  'valorant-win64-shipping': 'VALORANT',
  valorant: 'VALORANT',
  'league of legends': 'League of Legends',
  leagueclientux: 'League of Legends',
  'fortniteclient-win64-shipping': 'Fortnite',
  'fortniteclient-win64-shipping_eac_eos': 'Fortnite',
  r5apex: 'Apex Legends',
  r5apex_dx12: 'Apex Legends',
  rainbowsix: 'Rainbow Six Siege',
  rainbowsix_vulkan: 'Rainbow Six Siege',
  'tslgame': 'PUBG',
  cs2: 'Counter-Strike 2',
  rustclient: 'Rust',
  escapefromtarkov: 'Escape from Tarkov',
  cod: 'Call of Duty',
  'overwatch': 'Overwatch 2',
  'discovery': 'THE FINALS',
  robloxplayerbeta: 'Roblox',
};

const PS = `
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class CdFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder s, ref uint n);
  public static string ImagePath(uint pid) {
    IntPtr h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION only
    if (h == IntPtr.Zero) return null;
    try { uint n = 1024; var s = new StringBuilder(1024); return QueryFullProcessImageName(h, 0, s, ref n) ? s.ToString() : null; }
    finally { CloseHandle(h); }
  }
}
"@
$h = [CdFg]::GetForegroundWindow(); $procId = 0
[void][CdFg]::GetWindowThreadProcessId($h, [ref]$procId)
$sb = New-Object System.Text.StringBuilder 512; [void][CdFg]::GetWindowText($h, $sb, 512)
$p = Get-Process -Id $procId -ErrorAction SilentlyContinue
$protected = @(${Object.keys(PROTECTED).map((n) => "'" + n + "'").join(',')})
$exePath = $null; if ($p -and ($protected -notcontains $p.ProcessName)) { try { $exePath = [CdFg]::ImagePath($procId) } catch {} }
$vi = $null; if ($exePath) { try { $vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exePath) } catch {} }
[pscustomobject]@{ exe = $p.ProcessName; title = $sb.ToString(); path = $exePath; product = $vi.ProductName; desc = $vi.FileDescription } | ConvertTo-Json -Compress
`;
const ENCODED = Buffer.from(PS, 'utf16le').toString('base64');

function foregroundInfo() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ENCODED],
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => {
        if (err) return resolve(null);
        try {
          resolve(JSON.parse(stdout.trim()));
        } catch {
          resolve(null);
        }
      }
    );
  });
}

const NOT_GAMES = new Set([
  'explorer', 'obs64', 'obs32', 'obs', 'clipdeck', 'fumo clip', 'electron', 'searchhost', 'shellexperiencehost',
  'startmenuexperiencehost', 'applicationframehost', 'lockapp', 'taskmgr', 'idle', 'textinputhost',
]);
const GENERIC_PRODUCT = /(microsoft|windows|unity|unreal|bootstrap|epic games|launcher|java\(tm\)|openjdk|electron|chromium|^game$)/i;

function cleanName(s) {
  return (s || '')
    .replace(/[™®©]/g, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/-Win64-Shipping|-Win32-Shipping|_x64|\.exe$/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 60);
}

/** Returns { exe, name } where name is the folder/game name. exeMap: user overrides exe -> name. */
function resolveGame(info, exeMap = {}) {
  if (!info || !info.exe) return { exe: null, name: 'Unsorted' };
  const exe = String(info.exe).toLowerCase();
  if (exeMap[exe]) return { exe, name: exeMap[exe] };
  if (PROTECTED[exe]) return { exe, name: PROTECTED[exe] };
  if (NOT_GAMES.has(exe)) return { exe: null, name: 'Desktop' };
  let name = '';
  if (exe === 'javaw' || exe === 'java') {
    name = cleanName((info.title || '').replace(/\s*[\d.]+.*$/, '')) || 'Java Game';
  } else {
    for (const cand of [info.product, info.desc]) {
      const c = cleanName(cand);
      if (c && !GENERIC_PRODUCT.test(c)) {
        name = c;
        break;
      }
    }
    if (!name) name = cleanName(info.title) || cleanName(info.exe);
  }
  return { exe, name: name || 'Unsorted' };
}

module.exports = { foregroundInfo, resolveGame, cleanName, PROTECTED };
