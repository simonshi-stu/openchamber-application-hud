Option Explicit
If WScript.Arguments.Count <> 2 Then WScript.Quit 1
Dim notifier
Set notifier = CreateObject("WScript.Shell")
notifier.Popup WScript.Arguments(1), 30, WScript.Arguments(0), 4160
