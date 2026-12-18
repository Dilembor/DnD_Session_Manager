Option Explicit
Dim shell, fs, folder, node, result
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
folder = fs.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = folder
node = "G:\Programs\NodeJS\node.exe"
If Not fs.FileExists(node) Then node = "node.exe"
result = shell.Run(Chr(34) & node & Chr(34) & " " & Chr(34) & fs.BuildPath(folder, "launch-dnd.cjs") & Chr(34), 0, True)
If result = 42 Then
  MsgBox "The DnD server on port 5000 has no Google Drive API. Close DnD, restart Windows, then launch this file from the updated project folder.", 48, "DnD Session Manager"
ElseIf result <> 0 Then
  MsgBox "DnD Session Manager could not start. Run node launch-dnd.cjs for details.", 48
End If
