# Registers a Windows scheduled task that checks receipts twice a day
# (7:00 AM and 3:00 PM local time). Run in PowerShell as the person whose
# desktop the browser should open on. The task runs only while that person is
# signed in, so the Edge window and any security-check pop-up appear on their
# screen. Edit the three paths first.
$ToolDir   = "C:\Tools\check-status"
$Receipts  = "C:\CaseData\receipts.txt"
$LogFile   = "C:\CaseData\status-changes.log"

$cmd = "cd `"$ToolDir`"; node bin\check-status.js --file `"$Receipts`" --changed-only --format summary *>> `"$LogFile`""
$action    = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -Command $cmd"
$triggers  = @(
  (New-ScheduledTaskTrigger -Daily -At 7:00AM),
  (New-ScheduledTaskTrigger -Daily -At 3:00PM)
)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName "USCIS case status check" -Action $action -Trigger $triggers -Principal $principal -Settings $settings
