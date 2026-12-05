// Apply the saved theme before first paint. A file, not an inline script, so the page's
// Content-Security-Policy can refuse every inline script.
try{var th=new URLSearchParams(location.search).get('theme')||localStorage.getItem('sl-theme');if(th)document.documentElement.dataset.theme=th;}catch(_){}
