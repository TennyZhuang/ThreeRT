; ThreeRT for Windows: the installer (Inno Setup 6; windows/build.ts compiles it on Windows with
; iscc /DVersion=<version> /DSource=<dist\ThreeRT> /DOutput=<dist>).
; For the user (no administrator): %LOCALAPPDATA%\Programs\ThreeRT, a Start menu entry and threert:// links.
; Updating is installing again; the app closes for it. The AppId is the one every version since 0.4 has had, so this
; installs over them. Since 0.6 there is no `threert` command line in the app: a PATH entry 0.4 added is taken out.

#ifndef Version
  #define Version "0.0.0"
#endif
#ifndef Source
  #define Source "..\..\dist\ThreeRT"
#endif
#ifndef Output
  #define Output "..\..\dist"
#endif

[Setup]
AppId={{6C2A9B7E-3F1D-4E58-9A0B-7D4C2E1F8A31}
AppName=ThreeRT
AppVersion={#Version}
AppVerName=ThreeRT {#Version}
#ifdef ThreeRTSigned
AppPublisher=Pocket Nexus, Inc.
SignTool=ThreeRTSign
SignedUninstaller=yes
#else
AppPublisher=ThreeRT
#endif
AppPublisherURL=https://threert.dev
AppSupportURL=https://threert.dev
DefaultDirName={localappdata}\Programs\ThreeRT
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
OutputDir={#Output}
OutputBaseFilename=ThreeRT-{#Version}-windows-x64-setup
SetupIconFile=..\app\ThreeRT.ico
UninstallDisplayIcon={app}\ThreeRT.exe
UninstallDisplayName=ThreeRT
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
ChangesEnvironment=yes
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: "desktop"; Description: "Create a desktop shortcut"; Flags: unchecked

[Files]
Source: "{#Source}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; What an older version had and this one does not (0.4: the Rust host, the CLI and its SDK).
Type: filesandordirs; Name: "{app}\Resources"
Type: filesandordirs; Name: "{app}\bin"
Type: files; Name: "{app}\threert_host.dll"
Type: files; Name: "{app}\dxcompiler-ms.dll"

[Icons]
Name: "{userprograms}\ThreeRT"; Filename: "{app}\ThreeRT.exe"; AppUserModelID: "ThreeRT.App"
Name: "{userdesktop}\ThreeRT"; Filename: "{app}\ThreeRT.exe"; Tasks: desktop

[Registry]
Root: HKCU; Subkey: "Software\Classes\threert"; ValueType: string; ValueName: ""; ValueData: "URL:ThreeRT package"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\threert"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\threert\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: """{app}\ThreeRT.exe"",0"
Root: HKCU; Subkey: "Software\Classes\threert\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\ThreeRT.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\threerts"; ValueType: string; ValueName: ""; ValueData: "URL:ThreeRT package"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\threerts"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\threerts\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: """{app}\ThreeRT.exe"",0"
Root: HKCU; Subkey: "Software\Classes\threerts\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\ThreeRT.exe"" ""%1"""

[Run]
Filename: "{app}\ThreeRT.exe"; Description: "Open ThreeRT"; Flags: nowait postinstall skipifsilent

[Code]
const
  EnvKey = 'Environment';
  AppKey = 'Software\ThreeRT\Installer';

var
  RemoveOurPath: Boolean;

function BinDir(): String;
begin
  Result := ExpandConstant('{app}\bin');
end;

procedure RemovePath();
var
  Path, Before, Installed: String;
  P: Integer;
begin
  if not RegQueryStringValue(HKCU, EnvKey, 'Path', Path) then exit;
  // Restore the exact original value (including its trailing separator) only if nobody has edited PATH since.
  if RegQueryStringValue(HKCU, AppKey, 'PathBefore', Before) and
     RegQueryStringValue(HKCU, AppKey, 'PathInstalled', Installed) and (Path = Installed) then begin
    RegWriteExpandStringValue(HKCU, EnvKey, 'Path', Before);
    exit;
  end;
  // Otherwise remove our entry alone, retaining changes made by the user or another installer.
  Path := ';' + Path + ';';
  P := Pos(';' + Lowercase(BinDir()) + ';', Lowercase(Path));
  if P = 0 then exit;
  Delete(Path, P, Length(BinDir()) + 1);
  Path := Copy(Path, 2, Length(Path) - 2);
  RegWriteExpandStringValue(HKCU, EnvKey, 'Path', Path);
end;

procedure ForgetPath();
begin
  RegDeleteValue(HKCU, AppKey, 'AddedPath');
  RegDeleteValue(HKCU, AppKey, 'PathBefore');
  RegDeleteValue(HKCU, AppKey, 'PathInstalled');
  RegDeleteKeyIfEmpty(HKCU, AppKey);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Added: Cardinal;
begin
  // 0.4's bin\ is gone: its PATH entry goes too.
  if (CurStep = ssPostInstall) and RegQueryDWordValue(HKCU, AppKey, 'AddedPath', Added) and (Added = 1) then begin
    RemovePath();
    ForgetPath();
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Added: Cardinal;
begin
  if CurUninstallStep = usUninstall then
    RemoveOurPath := RegQueryDWordValue(HKCU, AppKey, 'AddedPath', Added) and (Added = 1);
  if CurUninstallStep = usPostUninstall then begin
    if RemoveOurPath then RemovePath();
    ForgetPath();
  end;
end;
