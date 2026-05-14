/**
 * XStream Player — Renderer Minimal Test
 */

// TEST: Can we access the API?
try {
  if (window.electronAPI) {
    window.electronAPI.debugLog('[MINIMAL] Script loaded, API exists');
  }
} catch (e) {
  console.error('[MINIMAL] Error checking API:', e);
}

// Show visual indication
document.body.style.backgroundColor = '#1a1a2e';
document.body.style.borderTop = '5px solid cyan';
document.body.innerHTML = '<h1 style="color: cyan; font-family: monospace; margin: 20px">Renderer Minimal Test<br/><small>If you see this, the script loaded!</small></h1>';

window.electronAPI?.debugLog('[MINIMAL] DOM updated with test message');
