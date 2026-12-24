; Piri Servis - kurulumda Windows güvenlik duvarında 8091/TCP portunu aç, kaldırınca sil.
; Kurulum kullanıcı bazlı (yönetici istemez); kural yönetici izni gerektirdiği için netsh "runas" ile ayrıca onay ister.
; Güncellemelerde kural zaten varsa tekrar sorulmaz.

!macro customInstall
  nsExec::ExecToStack 'netsh advfirewall firewall show rule name="Piri Servis 8091"'
  Pop $0
  Pop $1
  ${If} $0 != 0
    ExecShell "runas" "$SYSDIR\netsh.exe" 'advfirewall firewall add rule name="Piri Servis 8091" dir=in action=allow protocol=TCP localport=8091 profile=any' SW_HIDE
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    nsExec::ExecToStack 'netsh advfirewall firewall show rule name="Piri Servis 8091"'
    Pop $0
    Pop $1
    ${If} $0 == 0
      ExecShell "runas" "$SYSDIR\netsh.exe" 'advfirewall firewall delete rule name="Piri Servis 8091"' SW_HIDE
    ${EndIf}
  ${EndIf}
!macroend
