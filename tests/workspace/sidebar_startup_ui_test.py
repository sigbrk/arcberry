"""Check the actual preview HTML's first-paint background with modules unavailable."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

preview = Path(__file__).resolve().parents[2] / 'preview'
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH', '/usr/bin/chromium'),
                               headless=True, args=['--no-sandbox', '--disable-dev-shm-usage'])
    for scheme, expected in [('light', 'rgb(243, 244, 246)'), ('dark', 'rgb(32, 34, 38)')]:
        for css_available in [False, True]:
            page = browser.new_page(color_scheme=scheme)
            html = (preview/'sidebar.html').read_text()
            # Simulate the initialization interval without executing the module.
            html = html.replace('<script type="module" src="workspace/sidebar.mjs"></script>', '')
            css = '<style>' + (preview/'workspace/sidebar.css').read_text() + '</style>' if css_available else ''
            html = html.replace('<link rel="stylesheet" href="workspace/sidebar.css">', css)
            page.set_content(html)
            assert page.locator('#workspace-shell').is_hidden()
            assert page.evaluate('getComputedStyle(document.documentElement).backgroundColor') == expected
            if css_available:
                page.locator('#workspace-shell').evaluate('(e)=>e.hidden=false')
                assert page.locator('#workspace-shell').evaluate('(e)=>getComputedStyle(e).backgroundColor') == expected
            page.close()
        print(f'PASS: {scheme} first-paint matches rendered sidebar even without external CSS or JS')
    browser.close()
