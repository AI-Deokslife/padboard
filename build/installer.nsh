; 패드가 접속할 수 있게 같은 네트워크(LocalSubnet)에서 오는 연결만 허용한다
!macro customInstall
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name=all program="$INSTDIR\PadBoard.exe"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="PadBoard" dir=in action=allow program="$INSTDIR\PadBoard.exe" remoteip=LocalSubnet profile=any enable=yes'
!macroend

!macro customUnInstall
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name=all program="$INSTDIR\PadBoard.exe"'
!macroend
