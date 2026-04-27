$file = "src/main/main.ts"
$content = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)

# Finde und ersetze die komplette Funktion validateAndCorrectWindowBounds
# Mit einer sauberen ASCII-only Version

$functionStart = "function validateAndCorrectWindowBounds"
$functionEnd = "^}\s*\n\s*//\s*---\s*PS Script Runner"

# Nutze eine einfache Suche nach der kompletten Funktion
if ($content -match "function validateAndCorrectWindowBounds\(state: WindowState\): WindowState \{[\s\S]*?\n\}") {
    $oldFunc = $matches[0]
    
    $newFunc = @'
function validateAndCorrectWindowBounds(state: WindowState): WindowState {
  if (!state.width || !state.height || state.x === undefined || state.y === undefined) {
    return state;
  }

  const displays = screen.getAllDisplays();
  if (displays.length === 0) {
    console.warn("[WindowBounds] No displays found, using default position");
    return { ...state, x: 0, y: 0 };
  }

  const windowRect = {
    left: state.x,
    top: state.y,
    right: state.x + state.width,
    bottom: state.y + state.height,
  };

  const MIN_VISIBLE_PX = 50;
  let isValid = false;

  for (const display of displays) {
    const bounds = display.bounds;
    const intersection = {
      left: Math.max(windowRect.left, bounds.x),
      top: Math.max(windowRect.top, bounds.y),
      right: Math.min(windowRect.right, bounds.x + bounds.width),
      bottom: Math.min(windowRect.bottom, bounds.y + bounds.height),
    };

    const overlapWidth = Math.max(0, intersection.right - intersection.left);
    const overlapHeight = Math.max(0, intersection.bottom - intersection.top);

    if (overlapWidth >= MIN_VISIBLE_PX && overlapHeight >= MIN_VISIBLE_PX) {
      isValid = true;
      break;
    }
  }

  if (isValid) {
    console.log(`[WindowBounds] Position valid: (${state.x}, ${state.y}) on display`);
    return state;
  }

  const primaryDisplay = screen.getPrimaryDisplay();
  const bounds = primaryDisplay.bounds;
  const correctedX = bounds.x + Math.max(0, (bounds.width - (state.width || 1280)) / 2);
  const correctedY = bounds.y + Math.max(0, (bounds.height - (state.height || 800)) / 2);

  console.warn(`[WindowBounds] Position off-screen: (${state.x}, ${state.y}) => moved to (${correctedX}, ${correctedY})`);

  return { ...state, x: correctedX, y: correctedY };
}
'@
    
    $content = $content.Replace($oldFunc, $newFunc)
    [System.IO.File]::WriteAllText($file, $content, [System.Text.Encoding]::UTF8)
    Write-Host "Function replaced successfully"
} else {
    Write-Host "ERROR: Could not find function to replace"
}
