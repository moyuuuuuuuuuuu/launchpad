!define LAUNCHPAD_SERVICE_SOURCES "${__FILEDIR__}"

!macro customInit
  StrCpy $INSTDIR "$PROGRAMFILES64\${APP_FILENAME}"
  InitPluginsDir
  File /oname=$PLUGINSDIR\launchpad-service-setup.ps1 "${LAUNCHPAD_SERVICE_SOURCES}\setup.ps1"
  nsExec::ExecToStack '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\launchpad-service-setup.ps1" -Action Stop'
  Pop $R0
  Pop $R1
  ${If} $R0 != 0
    MessageBox MB_ICONSTOP "无法停止启动台后台服务。原配对数据已保留。请先停止服务后重试安装。"
    Abort
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
Function .onGUIEnd
  nsExec::ExecToStack '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\launchpad-service-setup.ps1" -Action Resume'
  Pop $R0
  Pop $R1
FunctionEnd
!endif

!macro customUnInit
  InitPluginsDir
  File /oname=$PLUGINSDIR\launchpad-service-setup.ps1 "${LAUNCHPAD_SERVICE_SOURCES}\setup.ps1"
  nsExec::ExecToStack '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\launchpad-service-setup.ps1" -Action Stop'
  Pop $R0
  Pop $R1
  ${If} $R0 != 0
    MessageBox MB_ICONSTOP "无法停止启动台后台服务，已停止卸载。原配对数据已保留。"
    Abort
  ${EndIf}
!macroend

!ifdef BUILD_UNINSTALLER
Function un.onGUIEnd
  nsExec::ExecToStack '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\launchpad-service-setup.ps1" -Action Resume'
  Pop $R0
  Pop $R1
FunctionEnd
!endif

!macro customInstall
  nsExec::ExecToStack '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\windows-service\setup.ps1" -Action Update -AppExecutable "$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  Pop $R0
  Pop $R1
  ${If} $R0 != 0
    MessageBox MB_ICONSTOP "后台服务更新未完成。配对数据已保留，请在电脑端设置中重新启用后台服务。"
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    nsExec::ExecToStack '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\windows-service\setup.ps1" -Action Remove'
    Pop $R0
    Pop $R1
    ${If} $R0 != 0
      MessageBox MB_ICONSTOP "无法停用启动台后台服务，已停止卸载。请先停止服务后重试。"
      Abort
    ${EndIf}
  ${EndIf}
!macroend
