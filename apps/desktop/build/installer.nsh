; ---------------------------------------------------------------------------
; DITAEditor Windows setup extras.
;
; electron-builder includes this file in its generated assisted (non-one-click)
; installer. It adds a single page after the install-directory page where the
; user picks the writable data folder and ticks the optional runtime
; components. Nothing is downloaded here: the choices are written to
; `%APPDATA%\<product>\installer-options.ini`, and the app downloads / unpacks
; them on its first launch with real progress and a retry button (see
; apps/desktop/src/bootstrap/).
;
; Hooks used: customInit / customPageAfterChangeDir / customInstall.
; ---------------------------------------------------------------------------

; The page and its functions exist only in the installer pass. electron-builder compiles this
; same include into the generated *uninstaller* too (`BUILD_UNINSTALLER`) and treats every
; makensis warning as an error — an unguarded `Page custom` leaves `warning 6010: install
; function "DitaOptionsPageCreate" not referenced`, which fails the Windows release build.
!ifndef BUILD_UNINSTALLER

!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "MUI2.nsh"

!define DITA_DEFAULT_DATA_DIR "$APPDATA\${PRODUCT_NAME}"
!define DITA_TOOLS_DIR "$LOCALAPPDATA\${PRODUCT_NAME}\tools"
!define DITA_OPTIONS_FILE "$APPDATA\${PRODUCT_NAME}\installer-options.ini"

Var DitaOptionsDialog
Var DitaDataDirField
Var DitaChkJre
Var DitaChkDitaOt
Var DitaChkNoto
Var DitaChkGit
Var DitaChkMarkitdown

; Captured on page leave: the dialog handles are invalid once the page is gone.
Var DitaDataDir
Var DitaComponentsCsv

; Appends `id` to the CSV when the checkbox is ticked.
!macro DITA_APPEND_COMPONENT HANDLE ID
  ${NSD_GetState} ${HANDLE} $0
  ${If} $0 == ${BST_CHECKED}
    ${If} $DitaComponentsCsv == ""
      StrCpy $DitaComponentsCsv "${ID}"
    ${Else}
      StrCpy $DitaComponentsCsv "$DitaComponentsCsv,${ID}"
    ${EndIf}
  ${EndIf}
!macroend

; Ticked by default, pre-cleared when the component is already on disk so an
; upgrade never re-downloads ~270 MB.
!macro DITA_CREATE_COMPONENT_CHECKBOX HANDLE TOP LABEL ID DETECT_PATH
  ${NSD_CreateCheckbox} 0 ${TOP}u 100% 10u "${LABEL}"
  Pop ${HANDLE}
  ${IfNot} ${FileExists} "${DETECT_PATH}"
    ${NSD_Check} ${HANDLE}
  ${EndIf}
!macroend

!macro customInit
  StrCpy $DitaDataDir "${DITA_DEFAULT_DATA_DIR}"
  StrCpy $DitaComponentsCsv ""
!macroend

!macro customPageAfterChangeDir
  Page custom DitaOptionsPageCreate DitaOptionsPageLeave
!macroend

Function DitaOptionsPageCreate
  !insertmacro MUI_HEADER_TEXT "数据目录与可选组件 / Data folder & components" "勾选的组件会在首次启动时自动下载安装 / Ticked components install on first launch"
  nsDialogs::Create 1018
  Pop $DitaOptionsDialog
  ${If} $DitaOptionsDialog == error
    Abort
  ${EndIf}

  ; --- Data folder ------------------------------------------------------
  ${NSD_CreateLabel} 0 0 100% 10u "数据目录（SQLite、手册工程、Git worktree、发布产物）/ Data folder"
  Pop $0

  ${NSD_CreateDirRequest} 0 12u 100% 12u "$DitaDataDir"
  Pop $DitaDataDirField

  ${NSD_CreateLabel} 0 27u 100% 20u "保持默认即沿用现有数据；改到其他盘符可规避 260 字符路径限制。/ Keeping the default preserves any existing data folder."
  Pop $0

  ; --- Optional components ---------------------------------------------
  ${NSD_CreateLabel} 0 52u 100% 10u "可选组件（可稍后在“插件与运行时”中重试）/ Optional components"
  Pop $0

  !insertmacro DITA_CREATE_COMPONENT_CHECKBOX $DitaChkJre 65 "JRE 21（Temurin，约 50 MB）— DITA-OT 运行前提" "jre" "${DITA_TOOLS_DIR}\jre\bin\java.exe"
  !insertmacro DITA_CREATE_COMPONENT_CHECKBOX $DitaChkDitaOt 77 "DITA-OT 4.2.1（约 55 MB）— HTML5 / PDF 发布与严格校验" "dita-ot" "${DITA_TOOLS_DIR}\dita-ot\bin\dita.bat"
  !insertmacro DITA_CREATE_COMPONENT_CHECKBOX $DitaChkNoto 89 "Noto Sans CJK SC 字体（约 95 MB）— 中日韩 PDF 排版" "noto-cjk" "$LOCALAPPDATA\Microsoft\Windows\Fonts\NotoSansCJK*"
  !insertmacro DITA_CREATE_COMPONENT_CHECKBOX $DitaChkGit 101 "Git for Windows（自动获取最新版，约 67 MB）— 分支、签出/签入与合并" "git" "$LOCALAPPDATA\Programs\Git\cmd\git.exe"
  !insertmacro DITA_CREATE_COMPONENT_CHECKBOX $DitaChkMarkitdown 113 "MarkItDown（uv + Python 3.12，约 15 MB 引导 + 约 250 MB 依赖）— Word / PPT / PDF 导入" "markitdown" "${DITA_TOOLS_DIR}\bin\markitdown.exe"

  ${NSD_CreateLabel} 0 127u 100% 20u "PDF CJK 插件与全部 HTML5 / PDF 主题已随程序内置，无需勾选；已安装的组件会自动跳过。"
  Pop $0

  nsDialogs::Show
FunctionEnd

Function DitaOptionsPageLeave
  ${NSD_GetText} $DitaDataDirField $0
  ${If} $0 == ""
    StrCpy $DitaDataDir "${DITA_DEFAULT_DATA_DIR}"
  ${Else}
    StrCpy $DitaDataDir $0
  ${EndIf}

  StrCpy $DitaComponentsCsv ""
  !insertmacro DITA_APPEND_COMPONENT $DitaChkJre "jre"
  !insertmacro DITA_APPEND_COMPONENT $DitaChkDitaOt "dita-ot"
  !insertmacro DITA_APPEND_COMPONENT $DitaChkNoto "noto-cjk"
  !insertmacro DITA_APPEND_COMPONENT $DitaChkGit "git"
  !insertmacro DITA_APPEND_COMPONENT $DitaChkMarkitdown "markitdown"
FunctionEnd

; Runs after the app files are in place (installSection.nsh).
!macro customInstall
  StrCpy $0 ""
  ${If} $DitaComponentsCsv != ""
    StrCpy $0 "1"
  ${EndIf}
  ${If} $DitaDataDir != ""
  ${AndIf} $DitaDataDir != "${DITA_DEFAULT_DATA_DIR}"
    StrCpy $0 "1"
  ${EndIf}

  ${If} $0 == "1"
    CreateDirectory "$APPDATA\${PRODUCT_NAME}"
    WriteINIStr "${DITA_OPTIONS_FILE}" "DITAEditor" "components" "$DitaComponentsCsv"
    ; Keeping the default folder is deliberately *not* recorded: the app then leaves an
    ; existing custom data folder untouched instead of resetting it on every upgrade.
    ${If} $DitaDataDir != "${DITA_DEFAULT_DATA_DIR}"
      WriteINIStr "${DITA_OPTIONS_FILE}" "DITAEditor" "dataDir" "$DitaDataDir"
    ${EndIf}
    WriteINIStr "${DITA_OPTIONS_FILE}" "DITAEditor" "setupVersion" "${VERSION}"
  ${EndIf}
!macroend

!endif ; BUILD_UNINSTALLER
