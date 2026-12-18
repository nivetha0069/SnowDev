// Builds the Windows installer for the kiwistack app, with nothing to download: it uses the Electron runtime that
// `npm install` already put in node_modules, Windows' own tar.exe, and IExpress (iexpress.exe, part of Windows).
//
//   npm run app:package                         (from the repository root)
//   npm run app:package -- --harness <folder>   bundle another copy of the harness (index.mjs, src/, API.md), such as
//                                               a checkout with changes not committed yet, with the roles folder
//                                               beside it (<folder>/../roles)
//
// Output, in app/dist/ (git-ignored):
//   kiwistack/                       the app, ready to run: kiwistack.exe, with the app in resources/app and the harness
//                                  in resources/harness (app/src/backend.mjs imports ../../harness/index.mjs), and the
//                                  roles in resources/roles: the harness's default kiwiRoot is the folder above it, and
//                                  each role's sandbox is set up from roles/<role> (AGENTS.md, settings.json)
//   kiwistack-Setup-<version>.exe    the installer. It installs for the current user, without admin rights, into
//                                  %LOCALAPPDATA%\Programs\kiwistack, adds Start menu and desktop shortcuts and an entry
//                                  in Settings > Apps so it can be removed, then starts kiwistack.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(APP, '..');
const DIST = join(APP, 'dist');
const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8'));
const VERSION = pkg.version;

if (process.platform !== 'win32') throw new Error('The installer is built on Windows: it needs iexpress.exe.');
const electronDist = join(ROOT, 'node_modules', 'electron', 'dist');
if (!existsSync(join(electronDist, 'electron.exe'))) throw new Error('Electron is missing: run npm install first.');
const SYS = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const TAR = join(SYS, 'tar.exe');
const IEXPRESS = join(SYS, 'iexpress.exe');
for (const tool of [TAR, IEXPRESS]) if (!existsSync(tool)) throw new Error(`${tool} is missing.`);

const step = (text) => console.log(`- ${text}`);
const argAt = process.argv.indexOf('--harness');
const HARNESS = argAt > 0 ? process.argv[argAt + 1] : join(ROOT, 'harness');
if (!HARNESS || !existsSync(join(HARNESS, 'index.mjs')) || !existsSync(join(HARNESS, 'src'))) throw new Error(`No harness (index.mjs and src/) in ${HARNESS}.`);

// 1. The app folder: Electron's runtime, renamed, with the app and the harness as its resources.
rmSync(DIST, { recursive: true, force: true });
const OUT = join(DIST, 'kiwistack');
step('copying the Electron runtime');
cpSync(electronDist, OUT, { recursive: true });
renameSync(join(OUT, 'electron.exe'), join(OUT, 'kiwistack.exe'));
// kiwistack's icon in kiwistack.exe itself. The window sets its own icon, but the taskbar button, Task Manager and Explorer
// show the program's icon whenever they can't match the window to a shortcut (a fresh install, a pin made before
// the shortcut carried kiwistack's app id), and that was Electron's. Done before the fuses: both rewrite the exe.
step('putting kiwistack\'s icon in kiwistack.exe');
console.log(execFileSync(join(SYS, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
  join(APP, 'tools', 'set-exe-icon.ps1'), '-Exe', join(OUT, 'kiwistack.exe'), '-Icon', join(APP, 'icons', 'icon.ico')], { encoding: 'utf8' }).trim());
// Electron's fuses, flipped in kiwistack.exe itself: it can't be used as a plain Node.js (ELECTRON_RUN_AS_NODE=1 runs any
// script under kiwistack's name), takes no NODE_OPTIONS, and opens no debugger from --inspect. Nothing in kiwistack needs
// those: the harness's node commands (npm, now-sdk build) run on the computer's own node (app/src/host-exec.mjs).
// GrantFileProtocolExtraPrivileges stays on, because the screens load from file://.
step('switching off run-as-node, NODE_OPTIONS and --inspect in kiwistack.exe');
await flipFuses(join(OUT, 'kiwistack.exe'), {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
});
rmSync(join(OUT, 'resources', 'default_app.asar'), { force: true });

step('copying the app and the harness');
const res = join(OUT, 'resources');
const appOut = join(res, 'app');
for (const name of ['main.mjs', 'preload.cjs', 'renderer', 'src', 'icons/icon.ico', 'icons/icon.png', 'README.md']) {
  cpSync(join(APP, name), join(appOut, name), { recursive: true });
}
// node-pty, for the terminal on the Roles tab: its JavaScript and its prebuilt Windows binaries, without the debug
// symbols (.pdb, most of its size), sources and tests. Without it the app still runs and opens terminals in a window.
const PTY = join(ROOT, 'node_modules', 'node-pty');
if (existsSync(join(PTY, 'prebuilds', 'win32-x64', 'pty.node'))) {
  const ptyOut = join(appOut, 'node_modules', 'node-pty');
  const keep = (src) => !/\.(pdb|map)$|\.test\.js$/.test(src);
  for (const name of ['package.json', 'LICENSE', 'lib', join('prebuilds', 'win32-x64')]) {
    cpSync(join(PTY, name), join(ptyOut, name), { recursive: true, filter: keep });
  }
} else {
  step('no node-pty here (run npm install): this build has no terminal of its own');
}
const { devDependencies, scripts, ...runtimePkg } = pkg;
writeFileSync(join(appOut, 'package.json'), `${JSON.stringify(runtimePkg, null, 2)}\n`);
step(`bundling the harness from ${HARNESS}`);
for (const name of ['index.mjs', 'src', 'API.md']) cpSync(join(HARNESS, name), join(res, 'harness', name), { recursive: true });
// The harness may import files from beside it (such as plugins/kiwistack/scripts/check-run.mjs): bundle each one, and
// what it imports in turn, at the same place relative to the harness, or the app could not load the harness at all.
{
  const repo = dirname(resolve(HARNESS));
  const seen = new Set();
  const scripts = (dir) => readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? scripts(f) : /\.(mjs|js|cjs)$/.test(n) ? [f] : [];
  });
  const follow = (file) => {
    const text = readFileSync(file, 'utf8');
    for (const [, spec] of text.matchAll(/(?:from\s*|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = resolve(dirname(file), spec);
      if (seen.has(target)) continue;
      seen.add(target);
      const inHarness = !relative(resolve(HARNESS), target).startsWith('..');
      if (inHarness) continue; // already copied with the harness
      const rel = relative(repo, target);
      if (rel.startsWith('..') || rel.split(sep)[0] === '') throw new Error(`The harness imports ${spec} from ${file}, outside ${repo}.`);
      if (!existsSync(target)) throw new Error(`The harness imports ${spec} from ${file}, which doesn't exist.`);
      mkdirSync(dirname(join(res, rel)), { recursive: true });
      cpSync(target, join(res, rel));
      step(`  and ${rel.split(sep).join('/')}, which the harness imports`);
      follow(target);
    }
  };
  for (const f of [join(HARNESS, 'index.mjs'), ...scripts(join(HARNESS, 'src'))]) follow(f);
}
const ROLES = join(HARNESS, '..', 'roles');
if (!existsSync(ROLES)) throw new Error(`No roles folder beside the harness: ${ROLES}.`);
step(`bundling the roles from ${ROLES}`);
cpSync(ROLES, join(res, 'roles'), { recursive: true });
cpSync(join(ROOT, 'LICENSE'), join(OUT, 'LICENSE.snowdev.txt'));

// 2. The payload: one zip (IExpress takes files, not folders) and the install script.
const WORK = join(DIST, 'installer');
mkdirSync(WORK, { recursive: true });
step('zipping the app');
execFileSync(TAR, ['-a', '-c', '-f', join(WORK, 'kiwistack.zip'), '-C', DIST, 'kiwistack'], { stdio: 'inherit' });

writeFileSync(join(WORK, 'install.ps1'), `# Installs kiwistack ${VERSION} for this user. Run by kiwistack-Setup-${VERSION}.exe.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework
$dir = Join-Path $env:LOCALAPPDATA 'Programs\\kiwistack'
try {
  if (Get-Process -Name kiwistack -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dir*" }) {
    [System.Windows.MessageBox]::Show('kiwistack is open. Quit it, then run the installer again.', 'kiwistack setup') | Out-Null
    exit 1
  }
  # this app was called SnowDev, then Stott: take an old copy away with its own uninstaller (stories and settings stay,
  # in the same settings folder). Both are checked before either is removed: an old uninstaller ends its app outright.
  $olds = @(@{ Name = 'Stott' }, @{ Name = 'SnowDev' })
  foreach ($o in $olds) {
    $o.Dir = Join-Path $env:LOCALAPPDATA "Programs\\$($o.Name)"
    if (Get-Process -Name $o.Name -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$($o.Dir)*" }) {
      [System.Windows.MessageBox]::Show("$($o.Name) (the old name of kiwistack) is open. Quit it, then run the installer again.", 'kiwistack setup') | Out-Null
      exit 1
    }
  }
  foreach ($o in $olds) {
    if (Test-Path (Join-Path $o.Dir 'uninstall.ps1')) { & (Join-Path $o.Dir 'uninstall.ps1') }
  }
  if (Test-Path $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
  New-Item -ItemType Directory -Force -Path (Split-Path $dir) | Out-Null
  & (Join-Path $env:SystemRoot 'System32\\tar.exe') -x -f (Join-Path $PSScriptRoot 'kiwistack.zip') -C (Split-Path $dir)
  if ($LASTEXITCODE -ne 0) { throw "tar couldn't unpack the app (exit $LASTEXITCODE)." }
  $exe = Join-Path $dir 'kiwistack.exe'
  $icon = Join-Path $dir 'resources\\app\\icons\\icon.ico'

  $shell = New-Object -ComObject WScript.Shell
  $links = @((Join-Path ([Environment]::GetFolderPath('Programs')) 'kiwistack.lnk'), (Join-Path ([Environment]::GetFolderPath('Desktop')) 'kiwistack.lnk'))
  foreach ($path in $links) {
    $link = $shell.CreateShortcut($path)
    $link.TargetPath = $exe; $link.WorkingDirectory = $dir; $link.IconLocation = "$icon,0"
    $link.Description = 'kiwistack: user stories, built and tested'
    $link.Save()
  }

  $uninstall = Join-Path $dir 'uninstall.ps1'
  @'
# Removes kiwistack for this user. Your stories, settings and .kiwistack folder are not touched.
$dir = Join-Path $env:LOCALAPPDATA 'Programs\\kiwistack'
Get-Process -Name kiwistack -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dir*" } | Stop-Process -Force
Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Programs')) 'kiwistack.lnk') -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Desktop')) 'kiwistack.lnk') -ErrorAction SilentlyContinue
Remove-Item -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\kiwistack' -Recurse -ErrorAction SilentlyContinue
Start-Process -WindowStyle Hidden cmd.exe -ArgumentList '/c', "timeout /t 2 >nul & rmdir /s /q \`"$dir\`""
'@ | Set-Content -LiteralPath $uninstall -Encoding UTF8

  $key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\kiwistack'
  New-Item -Path $key -Force | Out-Null
  $values = @{
    DisplayName = 'kiwistack'; DisplayVersion = '${VERSION}'; Publisher = 'kiwistack'; DisplayIcon = $icon; InstallLocation = $dir
    UninstallString = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \`"$uninstall\`""
  }
  foreach ($name in $values.Keys) { New-ItemProperty -Path $key -Name $name -Value $values[$name] -PropertyType String -Force | Out-Null }
  New-ItemProperty -Path $key -Name NoModify -Value 1 -PropertyType DWord -Force | Out-Null
  New-ItemProperty -Path $key -Name NoRepair -Value 1 -PropertyType DWord -Force | Out-Null

  # The installer runs hidden; without -WindowStyle Normal kiwistack would inherit that and open minimized.
  Start-Process -FilePath $exe -WorkingDirectory $dir -WindowStyle Normal
} catch {
  [System.Windows.MessageBox]::Show("kiwistack couldn't be installed: $($_.Exception.Message)", 'kiwistack setup') | Out-Null
  exit 1
}
`);

// 3. The installer: an IExpress package that unpacks the two files to a temporary folder and runs install.ps1.
const target = join(DIST, `kiwistack-Setup-${VERSION}.exe`);
const sed = join(WORK, 'snowdev.sed');
const INSTALL = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File install.ps1';
writeFileSync(sed, [
  '[Version]', 'Class=IEXPRESS', 'SEDVersion=3',
  '[Options]', 'PackagePurpose=InstallApp', 'ShowInstallProgramWindow=0', 'HideExtractAnimation=0', 'UseLongFileName=1',
  'InsideCompressed=0', 'CAB_FixedSize=0', 'CAB_ResvCodeSigning=0', 'RebootMode=N', 'InstallPrompt=%InstallPrompt%',
  'DisplayLicense=%DisplayLicense%', 'FinishMessage=%FinishMessage%', 'TargetName=%TargetName%',
  'FriendlyName=%FriendlyName%', 'AppLaunched=%AppLaunched%', 'PostInstallCmd=%PostInstallCmd%',
  'AdminQuietInstCmd=%AdminQuietInstCmd%', 'UserQuietInstCmd=%UserQuietInstCmd%', 'SourceFiles=SourceFiles',
  '[Strings]',
  `InstallPrompt=Install kiwistack ${VERSION} for this user?`,
  'DisplayLicense=', 'FinishMessage=',
  `TargetName=${target}`,
  'FriendlyName=kiwistack setup',
  // /Q (quiet) runs the QuietInstCmd lines instead of AppLaunched, so all three are the same.
  `AppLaunched=${INSTALL}`, 'PostInstallCmd=<None>', `AdminQuietInstCmd=${INSTALL}`, `UserQuietInstCmd=${INSTALL}`,
  'FILE0="install.ps1"', 'FILE1="kiwistack.zip"',
  '[SourceFiles]', `SourceFiles0=${WORK}\\`,
  '[SourceFiles0]', '%FILE0%=', '%FILE1%=',
  '',
].join('\r\n'));
step('building the installer with IExpress (a few minutes)');
execFileSync(IEXPRESS, ['/N', '/Q', sed], { stdio: 'inherit' });
if (!existsSync(target)) throw new Error('IExpress did not write the installer.');
console.log(`\nInstaller: ${target}\nApp folder: ${OUT}`);
