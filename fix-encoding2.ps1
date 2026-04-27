$file = "src/main/main.ts"
$content = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)

# Ersetze alle problematischen Unicode-Zeichen systematisch
# Dies ist umfassender als das erste Skript
$replacements = @(
    ('ungültig', 'invalid'),
    ('gültig', 'valid'),
    ('→', '=>'),
    ('für', 'for'),
    ('Stellt sicher', 'Ensures'),
    ('Fenster-Rechteck', 'window-rect'),
    ('Prüfe:', 'Check:'),
    ('×', 'x'),
    ('Überlappung', 'overlap'),
    ('Keine Bounds zum validieren', 'No bounds to validate'),
    ('Keine Displays gefunden', 'No displays found'),
    ('verwende Default-Position', 'using default position'),
    ('auf einem Display', 'on a display'),
    ('korrigiert auf Primary Display', 'moved to primary display'),
    ('auf Primary Display setzen', 'moved to primary display')
)

foreach ($pair in $replacements) {
    $old = $pair[0]
    $new = $pair[1]
    if ($content.Contains($old)) {
        Write-Host "Replacing: $old => $new"
        $content = $content.Replace($old, $new)
    }
}

[System.IO.File]::WriteAllText($file, $content, [System.Text.Encoding]::UTF8)
Write-Host "All fixes applied successfully"
