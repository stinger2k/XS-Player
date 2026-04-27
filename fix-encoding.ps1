$file = "src/main/main.ts"
$content = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)

# Ersetze problematische Unicode-Zeichen
$content = $content -replace "gültig auf Display.*?\)", "on display`)"
$content = $content -replace "→", "=>"
$content = $content -replace "für", "for"
$content = $content -replace "Stellt sicher", "Ensures"
$content = $content -replace "Fenster-Rechteck", "window rect"
$content = $content -replace "Prüfe:", "Check:"
$content = $content -replace "×", "x"
$content = $content -replace "Überlappung", "overlap"
$content = $content -replace "gültig", "valid"
$content = $content -replace "ungültig", "invalid"
$content = $content -replace "Keine Bounds zum validieren", "No bounds to validate"
$content = $content -replace "Keine Displays gefunden", "No displays found"
$content = $content -replace "verwende Default-Position", "using default position"
$content = $content -replace "auf einem Display", "on a display"
$content = $content -replace "Primary Display", "primary display"
$content = $content -replace "korrigiert auf", "moved to"

[System.IO.File]::WriteAllText($file, $content, [System.Text.Encoding]::UTF8)
Write-Host "File fixed successfully"
