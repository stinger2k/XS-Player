// Absolut minimal test renderer
console.log("[TEST] test-renderer.js loaded at " + new Date().toISOString());
document.body.innerHTML = "<div style='color:green;padding:20px;font-family:monospace'>[TEST] Test-Renderer Loaded!<br>window.electronAPI exists: " + (!!window.electronAPI) + "</div>";
