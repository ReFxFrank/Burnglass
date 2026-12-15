; Nightglass (formerly Burnglass, formerly Pulse) - Inno Setup 6 script for
; NightglassSetup.exe (CI also publishes the same bytes as BurnglassSetup.exe
; for old download links).
;
; Wraps the same binaries the release already ships: dist-exe\nightglass.exe
; (required) and, when it was built, dist-strip\nightglass-strip.exe (the
; taskbar companion). Installs PER USER, no admin:
;   - an upgrade of a PulseSetup / BurnglassSetup install stays in its folder
;     (Inno's own UsePreviousAppDir, keyed on the unchanged AppId);
;   - a folder made by `pulse.exe --install` (%LOCALAPPDATA%\Programs\Pulse)
;     or `burnglass.exe --install` (%LOCALAPPDATA%\Programs\Burnglass), which
;     Inno has no record of, is reused too - see DefaultInstallDir;
;   - only a machine with none of them gets %LOCALAPPDATA%\Programs\Nightglass.
; Upgrading an older folder also refreshes the compat twins that are ALREADY
; there (identical bytes, never newly created): burnglass.exe (Burnglass 2.x)
; and pulse.exe (Pulse 1.x) next to nightglass.exe, and likewise an existing
; burnglass-strip.exe / pulse-strip.exe next to nightglass-strip.exe. Claude
; Code's status line / effort hook, pinned taskbar items, old Run values and a
; config "stripPath" hold those absolute paths, and Nightglass may never edit
; ~/.claude to re-point them.
; The data folder stays %USERPROFILE%\.burnglass (not renamed, no migration).
;
; Build (from anywhere, after `node build/make-exe.mjs`):
;   iscc /DMyAppVersion=3.0.0 build\installer.iss
;   -> dist-installer\NightglassSetup.exe
; CI also passes /DMyAppVersionNum (numeric) and /DMyAppURL (the repo URL).
;
; NOTE: the binaries are UNSIGNED. SmartScreen will warn on this installer
; (More info -> Run anyway). Nothing here claims otherwise.
;
; ASCII only, deliberately: Inno reads a .iss without a UTF-8 BOM in the system
; ANSI codepage, so non-ASCII text would render differently per machine.

#ifndef MyAppVersion
; Fallback so a bare `iscc build\installer.iss` (no define) still compiles,
; which is how you syntax-check this locally. CI always passes the real tag.
#define MyAppVersion "0.0.0"
#endif
; VersionInfoVersion must be numeric (a.b.c.d). A prerelease such as
; 2.0.0-rc.1 keeps its full string in AppVersion only.
#ifndef MyAppVersionNum
#if Pos("-", MyAppVersion) > 0
#define MyAppVersionNum Copy(MyAppVersion, 1, Pos("-", MyAppVersion) - 1)
#else
#define MyAppVersionNum MyAppVersion
#endif
#endif

#define MyAppName "Nightglass"
#define MyAppPublisher "ReFxFrank"
#ifndef MyAppURL
#define MyAppURL "https://github.com/ReFxFrank/Nightglass"
#endif
#define MyAppExe "nightglass.exe"
; The older names of the same binary. Kept as twins in upgraded folders that
; already hold them: V2Exe = Burnglass 2.x, LegacyExe = Pulse 1.x.
#define V2Exe "burnglass.exe"
#define LegacyExe "pulse.exe"
; The strip under its current and its two older names (same rule).
#define StripExe "nightglass-strip.exe"
#define V2StripExe "burnglass-strip.exe"
#define LegacyStripExe "pulse-strip.exe"
; The HKCU Run entry Nightglass also manages itself (Server panel toggle /
; `nightglass.exe --startup on|off`). Same key, same value name, same data
; shape, so the two paths stay interchangeable and overwrite each other.
; The value NAME is FROZEN as "Pulse" (it is invisible in Settings > Startup,
; which shows the exe): renaming it would leave two sign-in entries for anyone
; with an older copy, and a v1 uninstaller could not remove the new one.
#define RunKey "Software\Microsoft\Windows\CurrentVersion\Run"
#define RunValue "Pulse"
; Add/Remove Programs keys written by `--install` (v1: Pulse, v2: Burnglass,
; v3: Nightglass). When this installer takes over that folder, its own
; {AppId}_is1 entry replaces them, so the app is listed once.
#define InstallKeyV1 "Software\Microsoft\Windows\CurrentVersion\Uninstall\Pulse"
#define InstallKeyV2 "Software\Microsoft\Windows\CurrentVersion\Uninstall\Burnglass"
#define InstallKeyV3 "Software\Microsoft\Windows\CurrentVersion\Uninstall\Nightglass"
; Anchor every source path to the script's own location rather than to the
; compiler's working directory, so `iscc build\installer.iss` works from any cwd.
#define RepoRoot SourcePath + "\.."

[Setup]
; AppId is the upgrade identity - NEVER change it, or existing installs stop
; being recognised as the same product and users end up with two copies.
; (It predates both renames; PulseSetup and BurnglassSetup installs upgrade
; in place, and Inno renames their Add/Remove Programs entry to Nightglass.)
AppId={{76C28179-9CBE-42EA-B9E6-7BE166115AD3}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}/issues
AppUpdatesURL={#MyAppURL}/releases/latest
VersionInfoVersion={#MyAppVersionNum}
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription=Nightglass Setup - local usage dashboard for AI coding agents
VersionInfoProductName={#MyAppName}

; Per-user install: no admin prompt anywhere, nothing written outside the
; user's own profile (plus the opt-in HKCU Run value below).
PrivilegesRequired=lowest
; Only consulted when Inno has no previous install of this AppId; see
; DefaultInstallDir in [Code].
DefaultDirName={code:DefaultInstallDir}
UsePreviousAppDir=yes
; Reusing an existing Pulse / Burnglass folder is the point, so don't warn.
DirExistsWarning=no
; No Start Menu group page - the shortcuts go straight into Programs, on the
; same paths `nightglass.exe --install` writes.
DisableProgramGroupPage=yes
UninstallDisplayName={#MyAppName}
UninstallDisplayIcon={app}\nightglass.ico
#ifndef NoSetupIcon
SetupIconFile={#RepoRoot}\build\brand\nightglass.ico
#endif
LicenseFile={#RepoRoot}\LICENSE

; The shipped binaries are x64; x64compatible also covers arm64 Windows, which
; runs them under emulation. (x64compatible needs Inno 6.3+.)
ArchitecturesAllowed=x64compatible
MinVersion=10.0

SourceDir={#RepoRoot}
OutputDir=dist-installer
OutputBaseFilename=NightglassSetup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern

; The server holds its own exe open while it runs, so an upgrade would hit a
; locked file. We stop it ourselves in PrepareToInstall (which also runs in
; silent mode) instead of letting Restart Manager put a close-programs page in
; the way.
CloseApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

; Task NAMES are unchanged from PulseSetup / BurnglassSetup so UsePreviousTasks
; carries each user's earlier ticks forward. Only the descriptions changed.
[Tasks]
Name: "desktopicon"; Description: "Create &desktop shortcuts (Nightglass and Nightglass - Stop)"; GroupDescription: "Shortcuts:"
; Startup is deliberately UNCHECKED: the Run key is the one thing Nightglass
; writes outside its own ~/.burnglass folder, so it only ever happens when the
; user asks for it here (or in the Server panel / `nightglass.exe --startup on`).
Name: "startup"; Description: "Start Nightglass when I sign in to Windows (server only, no browser popup)"; GroupDescription: "Options:"; Flags: unchecked
; Installing the strip binary only makes it available; it stays off until the
; user enables "Nightglass Strip" in the dashboard's Server panel.
Name: "strip"; Description: "Include Nightglass Strip, the taskbar strip companion (enable it later in the Server panel)"; GroupDescription: "Options:"; Flags: unchecked

; [InstallDelete] is deliberately EMPTY. Up to 2.x it deleted {app}\pulse-strip.exe
; when the new strip was installed; that broke a config "stripPath" naming the
; file (an explicit stripPath never falls back). Older strips that are already
; here are now refreshed in place instead (see [Files]); the server prefers
; nightglass-strip.exe and never starts a second copy.

[Files]
Source: "dist-exe\{#MyAppExe}"; DestDir: "{app}"; Flags: ignoreversion
; The compat twins: the same binary under its Burnglass / Pulse names, only in
; a folder that already had that file (an upgrade). Inno stores the source once.
Source: "dist-exe\{#MyAppExe}"; DestDir: "{app}"; DestName: "{#V2Exe}"; Flags: ignoreversion; Check: WantBurnglassTwin
Source: "dist-exe\{#MyAppExe}"; DestDir: "{app}"; DestName: "{#LegacyExe}"; Flags: ignoreversion; Check: WantPulseTwin
; skipifsourcedoesntexist: a build machine without the .NET toolchain has no
; strip, and that must not break the installer build.
; Written when the strip task is ticked, AND refreshed whenever this folder
; already has one (like the twins below): a later run with the task unticked
; must not leave a stale nightglass-strip.exe beside fresh twins — the server
; launches nightglass-strip.exe first.
Source: "dist-strip\{#StripExe}"; DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist; Check: WantNightglassStrip
; An older strip that is already in this folder is refreshed under its own
; name (same bytes), whatever the strip task says: a stale copy would keep
; running old code, and a stripPath or a shortcut may name it.
Source: "dist-strip\{#StripExe}"; DestDir: "{app}"; DestName: "{#V2StripExe}"; Flags: ignoreversion skipifsourcedoesntexist; Check: WantBurnglassStripTwin
Source: "dist-strip\{#StripExe}"; DestDir: "{app}"; DestName: "{#LegacyStripExe}"; Flags: ignoreversion skipifsourcedoesntexist; Check: WantPulseStripTwin
; Shortcut + Add/Remove Programs icon. A separate file on purpose: it shows the
; brand even if the exe itself was built without the stamped icon.
Source: "build\brand\nightglass.ico"; DestDir: "{app}"; Flags: ignoreversion
; The 2.x icon file, refreshed with the new art ONLY where it already exists:
; taskbar pins copied from the old shortcuts use IconLocation={app}\burnglass.ico,
; and deleting it would blank them. Never [InstallDelete] it.
Source: "build\brand\nightglass.ico"; DestDir: "{app}"; DestName: "burnglass.ico"; Flags: ignoreversion; Check: WantBurnglassIcon
Source: "LICENSE"; DestDir: "{app}"; DestName: "LICENSE.txt"; Flags: ignoreversion
; Nightglass Strip is a port of openusage-windows (MIT); MIT requires the notice
; to travel with the binary, so it ships whenever a strip does.
Source: "strip\LICENSE-openusage"; DestDir: "{app}"; DestName: "LICENSE-openusage.txt"; Flags: ignoreversion skipifsourcedoesntexist; Check: WantStripLicense

[Icons]
; Flat entries (no group folder) so they land on exactly the paths
; `nightglass.exe --install` / `--install-shortcuts` use: running either
; afterwards overwrites these instead of duplicating them. The old "Pulse" /
; "Pulse - Stop" and "Burnglass" / "Burnglass - Stop" shortcuts that pointed
; into this folder are removed in CurStepChanged (Inno never removes an older
; version's [Icons] by itself).
; Launching nightglass.exe when a server is already up just opens the dashboard,
; so the "Nightglass" entry doubles as "open the dashboard"; a separate localhost
; shortcut would only be a duplicate that dead-ends whenever it is stopped.
Name: "{autoprograms}\Nightglass"; Filename: "{app}\{#MyAppExe}"; WorkingDir: "{app}"; IconFilename: "{app}\nightglass.ico"; Comment: "Start Nightglass (opens the dashboard if it is already running)"
Name: "{autoprograms}\Nightglass - Stop"; Filename: "{app}\{#MyAppExe}"; Parameters: "--stop"; WorkingDir: "{app}"; IconFilename: "{app}\nightglass.ico"; Comment: "Stop the running Nightglass server"
Name: "{autodesktop}\Nightglass"; Filename: "{app}\{#MyAppExe}"; WorkingDir: "{app}"; IconFilename: "{app}\nightglass.ico"; Comment: "Start Nightglass (opens the dashboard if it is already running)"; Tasks: desktopicon
Name: "{autodesktop}\Nightglass - Stop"; Filename: "{app}\{#MyAppExe}"; Parameters: "--stop"; WorkingDir: "{app}"; IconFilename: "{app}\nightglass.ico"; Comment: "Stop the running Nightglass server"; Tasks: desktopicon

[Registry]
; The startup entry, identical to what the server writes for itself: quoted exe
; path plus --no-open, which starts the server at sign-in without a browser.
; uninsdeletevalue removes it again when Nightglass is uninstalled.
; There is deliberately NO "delete when the task is unchecked" counterpart: a
; user who turned startup on in the Server panel should not have it silently
; turned off by running an upgrade installer. Turning it off is the Server panel
; toggle, `nightglass.exe --startup off`, or uninstalling.
Root: HKCU; Subkey: "{#RunKey}"; ValueType: string; ValueName: "{#RunValue}"; ValueData: """{app}\{#MyAppExe}"" --no-open"; Flags: uninsdeletevalue; Tasks: startup

[Run]
Filename: "{app}\{#MyAppExe}"; Description: "Start Nightglass now (opens the dashboard)"; Flags: postinstall nowait skipifsilent

[UninstallRun]
; Stop the server before its files are deleted, otherwise the running exe is
; locked and the uninstall leaves it behind. The RunOnceId predates both
; renames; keep it. CurUninstallStepChanged also stops it (trying burnglass.exe
; and pulse.exe too).
Filename: "{app}\{#MyAppExe}"; Parameters: "--stop"; RunOnceId: "StopPulse"; Flags: runhidden skipifdoesntexist

[UninstallDelete]
; Intentionally empty. Settings, logs and sealed history live in
; %USERPROFILE%\.burnglass (the data folder keeps its Burnglass name on
; purpose) and, from Pulse, %USERPROFILE%\.pulse. They are the USER'S DATA -
; uninstalling the program must never delete them. Anything ever added here
; must stay inside {app}.

[Messages]
; Say plainly that the data folders survived, rather than leaving people guessing.
UninstalledAll=%1 was successfully removed from your computer.%n%nYour Nightglass settings and usage history in the .burnglass folder of your user profile (and the older .pulse folder, if you have one) were left untouched.

[Code]
var
  // What {app} already held BEFORE this install - decides which compat twins
  // are refreshed beside nightglass.exe / nightglass-strip.exe (a twin is
  // never newly created). Set in PrepareToInstall: a Check must not expand
  // {app} itself, because Inno may evaluate it before the folder is known.
  PulseTwin: Boolean;          // pulse.exe (a Pulse 1.x folder)
  BurnglassTwin: Boolean;      // burnglass.exe (a Burnglass 2.x folder)
  PulseStripTwin: Boolean;     // pulse-strip.exe
  BurnglassStripTwin: Boolean; // burnglass-strip.exe
  NightglassStrip: Boolean;    // nightglass-strip.exe (an earlier Nightglass install)
  BurnglassIcon: Boolean;      // burnglass.ico (2.x shortcut / pin icon)

function PulseProgramsDir: String;
begin
  Result := ExpandConstant('{localappdata}\Programs\Pulse');
end;

function BurnglassProgramsDir: String;
begin
  Result := ExpandConstant('{localappdata}\Programs\Burnglass');
end;

// A folder holds the app when it has the exe under ANY of its three names.
function DirHoldsApp(const Dir: String): Boolean;
var
  D: String;
begin
  Result := False;
  if Dir = '' then
    Exit;
  D := AddBackslash(Dir);
  Result := FileExists(D + '{#MyAppExe}') or FileExists(D + '{#V2Exe}') or FileExists(D + '{#LegacyExe}');
end;

// The InstallLocation of an `--install` Add/Remove Programs key, when that
// folder still holds the app; '' otherwise.
function KeyLocationHoldingApp(const Key: String): String;
var
  Loc: String;
begin
  Result := '';
  if RegQueryStringValue(HKCU, Key, 'InstallLocation', Loc) then
  begin
    Loc := RemoveBackslashUnlessRoot(Loc);
    if DirHoldsApp(Loc) then
      Result := Loc;
  end;
end;

// DefaultDirName. Inno uses it only when it has no previous install of this
// AppId, so a PulseSetup / BurnglassSetup upgrade never gets here.
// `pulse.exe --install` installed into %LOCALAPPDATA%\Programs\Pulse and
// `burnglass.exe --install` into Programs\Burnglass, both without Inno's _is1
// key; picking Programs\Nightglass then would split the machine into two
// installs (two Add/Remove entries, a stale copy still started at sign-in). So
// reuse any folder that already holds the app - converge, never split - and
// use Programs\Nightglass only for a genuinely fresh machine. The server's
// programsDir() uses the same order (Programs\Pulse > Programs\Burnglass >
// Programs\Nightglass).
function DefaultInstallDir(Param: String): String;
var
  Loc: String;
begin
  if DirHoldsApp(PulseProgramsDir) then
  begin
    Result := PulseProgramsDir;
    Exit;
  end;
  Loc := KeyLocationHoldingApp('{#InstallKeyV1}');
  if Loc <> '' then
  begin
    Result := Loc;
    Exit;
  end;
  if DirHoldsApp(BurnglassProgramsDir) then
  begin
    Result := BurnglassProgramsDir;
    Exit;
  end;
  Loc := KeyLocationHoldingApp('{#InstallKeyV2}');
  if Loc <> '' then
  begin
    Result := Loc;
    Exit;
  end;
  Loc := KeyLocationHoldingApp('{#InstallKeyV3}');
  if Loc <> '' then
  begin
    Result := Loc;
    Exit;
  end;
  Result := ExpandConstant('{localappdata}\Programs\Nightglass');
end;

function WantPulseTwin: Boolean;
begin
  Result := PulseTwin;
end;

function WantBurnglassTwin: Boolean;
begin
  Result := BurnglassTwin;
end;

function WantPulseStripTwin: Boolean;
begin
  Result := PulseStripTwin;
end;

function WantBurnglassStripTwin: Boolean;
begin
  Result := BurnglassStripTwin;
end;

// The strip task, or a nightglass-strip.exe this folder already had.
function WantNightglassStrip: Boolean;
begin
  Result := WizardIsTaskSelected('strip') or NightglassStrip;
end;

function WantBurnglassIcon: Boolean;
begin
  Result := BurnglassIcon;
end;

// The openusage-windows MIT notice travels with every strip this run writes.
function WantStripLicense: Boolean;
begin
  Result := WizardIsTaskSelected('strip') or NightglassStrip or BurnglassStripTwin or PulseStripTwin;
end;

function SamePath(const A, B: String): Boolean;
begin
  Result := CompareText(RemoveBackslashUnlessRoot(A), RemoveBackslashUnlessRoot(B)) = 0;
end;

// True when Path lies inside Dir (case-insensitive, whole folder names).
function InsideDir(const Path, Dir: String): Boolean;
begin
  Result := Pos(Lowercase(AddBackslash(Dir)), Lowercase(Path)) > 0;
end;

// `--stop` is port-based, so ANY copy of the exe stops whichever server is
// running. Returns True once one of them could be started.
function TryStop(const Exe: String): Boolean;
var
  ResultCode: Integer;
begin
  Result := False;
  if FileExists(Exe) then
    Result := Exec(Exe, '--stop', ExtractFileDir(Exe), SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

// Try the exe of Dir under its three names, newest first.
function TryStopIn(const Dir: String): Boolean;
begin
  Result := TryStop(AddBackslash(Dir) + '{#MyAppExe}');
  if not Result then
    Result := TryStop(AddBackslash(Dir) + '{#V2Exe}');
  if not Result then
    Result := TryStop(AddBackslash(Dir) + '{#LegacyExe}');
end;

// Ask a running server to shut down so its exe can be replaced or removed.
// On the first upgrade of an older folder only burnglass.exe or pulse.exe
// exists - and it is the one that is running - so they are tried after
// nightglass.exe, then (on install) the Programs\Pulse and Programs\Burnglass
// copies.
procedure StopRunning(const AppDir: String; AlsoOldDirs: Boolean);
var
  Stopped: Boolean;
begin
  Stopped := TryStopIn(AppDir);
  if (not Stopped) and AlsoOldDirs and not SamePath(AppDir, PulseProgramsDir) then
    Stopped := TryStopIn(PulseProgramsDir);
  if (not Stopped) and AlsoOldDirs and not SamePath(AppDir, BurnglassProgramsDir) then
    Stopped := TryStopIn(BurnglassProgramsDir);
  // The server acknowledges the stop and then exits; give it a moment to
  // release the file handle before we copy over it.
  if Stopped then
    Sleep(1500);
end;

// The strip holds its own exe open and has no stop switch of its own. End the
// copies that run FROM THIS FOLDER only (a strip started from anywhere else is
// left alone), under any of its three names. powershell.exe and CIM are
// Windows builtins; CIM reports the full image path even from this 32-bit
// Setup process.
procedure StopStrips(const AppDir: String);
var
  Dir, Cmd: String;
  ResultCode: Integer;
begin
  Dir := AddBackslash(AppDir);
  // PowerShell treats ' and the typographic U+2018..U+201B all as single
  // quotes inside a '...' literal - double every one (a profile such as
  // C:\Users\Sean O'Neill with a typographic apostrophe otherwise breaks the
  // command).
  StringChangeEx(Dir, '''', '''''', True);
  StringChangeEx(Dir, #$2018, #$2018#$2018, True);
  StringChangeEx(Dir, #$2019, #$2019#$2019, True);
  StringChangeEx(Dir, #$201A, #$201A#$201A, True);
  StringChangeEx(Dir, #$201B, #$201B#$201B, True);
  Cmd := '-NoProfile -NonInteractive -Command "$d = ''' + Dir + '''; ' +
    'Get-CimInstance Win32_Process -Filter \"Name=''{#StripExe}'' OR Name=''{#V2StripExe}'' OR Name=''{#LegacyStripExe}''\" | ' +
    'Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($d, [System.StringComparison]::OrdinalIgnoreCase) } | ' +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; ' +
    'Wait-Process -Id $_.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }"';
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), Cmd, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  // BEFORE anything is stopped or written: [Files] would otherwise create the
  // very files these flags look for.
  PulseTwin := FileExists(ExpandConstant('{app}\{#LegacyExe}'));
  BurnglassTwin := FileExists(ExpandConstant('{app}\{#V2Exe}'));
  PulseStripTwin := FileExists(ExpandConstant('{app}\{#LegacyStripExe}'));
  BurnglassStripTwin := FileExists(ExpandConstant('{app}\{#V2StripExe}'));
  NightglassStrip := FileExists(ExpandConstant('{app}\{#StripExe}'));
  BurnglassIcon := FileExists(ExpandConstant('{app}\burnglass.ico'));
  StopRunning(ExpandConstant('{app}'), True);
  StopStrips(ExpandConstant('{app}'));
  Result := '';
end;

// ---- post-install: finish the Pulse / Burnglass -> Nightglass switch for THIS folder ----

// Replace the first occurrence of OldPath (case-insensitive) in Data with
// NewPath. Returns False when OldPath is not in Data.
function ReplacePathIn(var Data: String; const OldPath, NewPath: String): Boolean;
var
  P: Integer;
begin
  P := Pos(Lowercase(OldPath), Lowercase(Data));
  Result := P > 0;
  if Result then
    Data := Copy(Data, 1, P - 1) + NewPath + Copy(Data, P + Length(OldPath), Length(Data));
end;

// A Run value that launches this folder's pulse.exe or burnglass.exe now
// launches nightglass.exe (same bytes, and the name the shortcuts use). The
// value name stays "Pulse" (frozen); any other arguments are kept. An entry
// pointing anywhere else (a portable copy) is not ours and is left alone. The
// twins stay for every other holder of the old path.
procedure RepointRunValue;
var
  Data, Dir: String;
  Changed: Boolean;
begin
  if not RegQueryStringValue(HKCU, '{#RunKey}', '{#RunValue}', Data) then
    Exit;
  Dir := AddBackslash(ExpandConstant('{app}'));
  Changed := ReplacePathIn(Data, Dir + '{#LegacyExe}', Dir + '{#MyAppExe}');
  if not Changed then
    Changed := ReplacePathIn(Data, Dir + '{#V2Exe}', Dir + '{#MyAppExe}');
  if Changed then
    RegWriteStringValue(HKCU, '{#RunKey}', '{#RunValue}', Data);
end;

// The target of a .lnk, or '' when it cannot be read.
function ShortcutTarget(const Lnk: String): String;
var
  Shell, Link: Variant;
begin
  Result := '';
  try
    Shell := CreateOleObject('WScript.Shell');
    Link := Shell.CreateShortcut(Lnk);
    Result := Link.TargetPath;
  except
    Result := '';
  end;
end;

// Remove an older-name shortcut, but only one that launches something in this
// folder: a "Pulse" / "Burnglass" shortcut to a portable exe elsewhere is the
// user's. If the target cannot be read at all, it is only assumed ours when
// this install IS an upgrade of a folder that held that generation's exe
// (AssumeOurs).
procedure RemoveOldShortcut(const Lnk: String; AssumeOurs: Boolean);
var
  Target: String;
begin
  if not FileExists(Lnk) then
    Exit;
  Target := ShortcutTarget(Lnk);
  if Target = '' then
  begin
    if AssumeOurs then
      DeleteFile(Lnk);
  end
  else if InsideDir(Target, ExpandConstant('{app}')) then
    DeleteFile(Lnk);
end;

procedure RemoveOldShortcutsIn(const Dir: String);
begin
  if Dir = '' then
    Exit;
  RemoveOldShortcut(AddBackslash(Dir) + 'Pulse.lnk', PulseTwin);
  RemoveOldShortcut(AddBackslash(Dir) + 'Pulse - Stop.lnk', PulseTwin);
  RemoveOldShortcut(AddBackslash(Dir) + 'Burnglass.lnk', BurnglassTwin);
  RemoveOldShortcut(AddBackslash(Dir) + 'Burnglass - Stop.lnk', BurnglassTwin);
end;

procedure RemoveOldShortcuts;
begin
  RemoveOldShortcutsIn(ExpandConstant('{autoprograms}'));
  RemoveOldShortcutsIn(ExpandConstant('{autodesktop}'));
  // The spots `--install` also wrote to when the Desktop is redirected
  // (OneDrive); duplicates of the above are simply not found.
  RemoveOldShortcutsIn(ExpandConstant('{%USERPROFILE}\Desktop'));
  if GetEnv('OneDrive') <> '' then
    RemoveOldShortcutsIn(AddBackslash(GetEnv('OneDrive')) + 'Desktop');
end;

// Add/Remove Programs: an `--install` entry for THIS folder is superseded by
// Inno's own entry, so the app is listed once.
procedure RemoveInstallKeyIfHere(const Key: String);
var
  Loc: String;
begin
  if RegQueryStringValue(HKCU, Key, 'InstallLocation', Loc) then
    if SamePath(Loc, ExpandConstant('{app}')) then
      RegDeleteKeyIncludingSubkeys(HKCU, Key);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    RepointRunValue;
    RemoveOldShortcuts;
    RemoveInstallKeyIfHere('{#InstallKeyV1}');
    RemoveInstallKeyIfHere('{#InstallKeyV2}');
    RemoveInstallKeyIfHere('{#InstallKeyV3}');
  end;
end;

// ---- uninstall ----

// The Run value may have been created by the server itself (Server panel /
// `--startup on`), in which case [Registry] never recorded it for
// uninsdeletevalue. Remove it when it points at the copy being uninstalled, so
// uninstalling never leaves a sign-in entry aimed at a deleted exe. One
// pointing anywhere else (a portable copy) is left alone.
procedure DeleteRunValueIfHere(const Name: String);
var
  Data: String;
begin
  if RegQueryStringValue(HKCU, '{#RunKey}', Name, Data) then
    if InsideDir(Data, ExpandConstant('{app}')) then
      RegDeleteValue(HKCU, '{#RunKey}', Name);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    StopRunning(ExpandConstant('{app}'), False);
    StopStrips(ExpandConstant('{app}'));
  end;
  if CurUninstallStep = usPostUninstall then
  begin
    DeleteRunValueIfHere('{#RunValue}');
    // Never written by this installer or by a server that follows the frozen
    // name, but cheap insurance against a stray one aimed at a deleted exe.
    DeleteRunValueIfHere('Burnglass');
    DeleteRunValueIfHere('Nightglass');
  end;
end;
