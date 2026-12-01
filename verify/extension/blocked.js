let d = {}; try { d = JSON.parse(decodeURIComponent(location.hash.slice(1))); } catch { /* nothing to show */ }
document.getElementById('problem').textContent = d.problem || 'not verified';
document.getElementById('url').textContent = d.url || '';
