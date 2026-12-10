const fs = require('fs');
const path = require('path');

console.log('=== SYNCING ALL 2,131 PRODUCTS TO SYSTEM ===');

// 1. Source: data/orgs/default/products.json
const sourceFile = path.join(__dirname, '../data/orgs/default/products.json');
if (!fs.existsSync(sourceFile)) {
    console.error('Source file not found:', sourceFile);
    process.exit(1);
}

const products = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
console.log(`Loaded ${products.length} products from ${sourceFile}`);

// Ensure each product has necessary fields
const cleanProducts = products.map((p, idx) => ({
    name: p.name,
    barcode: (p.barcode && p.barcode !== '') ? p.barcode : '-',
    price: Number(p.price) || 0,
    buyingPrice: Number(p.buyingPrice) || Math.round((Number(p.price) || 0) * 0.7 * 100) / 100,
    qty: p.qty !== undefined ? Number(p.qty) : (p.quantity !== undefined ? Number(p.quantity) : 50),
    category: p.category || 'General',
    taxRate: p.taxRate !== undefined ? parseInt(p.taxRate, 10) : 16,
    _searchStr: (p._searchStr || `${p.name} ${p.barcode || ''} ${p.category || ''}`).toLowerCase()
}));

const productsJsonStr = JSON.stringify(cleanProducts, null, 2);
const compactJsonStr = JSON.stringify(cleanProducts);

// 2. Write to products.json
fs.writeFileSync(path.join(__dirname, '../products.json'), productsJsonStr, 'utf8');
console.log('Updated /products.json');

// Write to web/products.json
const webDir = path.join(__dirname, '../web');
if (!fs.existsSync(webDir)) fs.mkdirSync(webDir, { recursive: true });
fs.writeFileSync(path.join(webDir, 'products.json'), productsJsonStr, 'utf8');
console.log('Updated /web/products.json');

// Write to data/orgs/sp-01/products.json
const sp01Dir = path.join(__dirname, '../data/orgs/sp-01');
if (fs.existsSync(sp01Dir)) {
    fs.writeFileSync(path.join(sp01Dir, 'products.json'), productsJsonStr, 'utf8');
    console.log('Updated /data/orgs/sp-01/products.json');
}

// 3. Update index.html and web/index.html
function updateHtmlFile(filePath) {
    if (!fs.existsSync(filePath)) return;
    let html = fs.readFileSync(filePath, 'utf8');

    // Embed in pos-products-json tag
    const tagOpen = '<script id="pos-products-json" type="application/json">';
    const tagClose = '</script>';
    const startIdx = html.indexOf(tagOpen);
    if (startIdx !== -1) {
        const endIdx = html.indexOf(tagClose, startIdx);
        if (endIdx !== -1) {
            html = html.substring(0, startIdx + tagOpen.length) + '\n' + compactJsonStr + '\n    ' + html.substring(endIdx);
        }
    }

    // Bump CATALOG_VER
    const NEW_CATALOG_VER = '2026.10.05-all-products-synced-v6';
    if (html.includes('CATALOG_VER')) {
        html = html.replace(/const CATALOG_VER\s*=\s*['"][^'"]+['"];/, `const CATALOG_VER = '${NEW_CATALOG_VER}';`);
    }

    // Update catalog reload button text
    html = html.replace(/Reload\s+[\d,]+\s+Products/i, `Reload ${cleanProducts.length.toLocaleString()} Products`);

    // Hide categoriesFilter on sales screen so products & category filters do not clutter the screen
    if (html.includes('id="categoriesFilter" style="')) {
        html = html.replace(
            /id="categoriesFilter"\s+style="([^"]*)"/,
            'id="categoriesFilter" style="display: none; $1"'
        );
    } else if (html.includes('id="categoriesFilter"')) {
        html = html.replace('id="categoriesFilter"', 'id="categoriesFilter" style="display: none;"');
    }

    // Add a clean system-sync status indicator in the Cart Space hero if not already present
    if (!html.includes('id="systemSyncStatusBadge"')) {
        const needle = '<div style="display: flex; gap: 0.5rem; align-items: center;">';
        const badgeHtml = `<div style="display: flex; gap: 0.5rem; align-items: center;">
                            <span id="systemSyncStatusBadge" style="font-size: 0.72rem; color: #10b981; font-weight: 600; display: inline-flex; align-items: center; gap: 5px; background: rgba(16, 185, 129, 0.1); padding: 4px 8px; border-radius: 3px; border: 1px solid rgba(16, 185, 129, 0.25);" title="All ${cleanProducts.length.toLocaleString()} master products are synced to the system. Scan barcode or type in the scanner box to sell.">
                                <span style="width: 6px; height: 6px; border-radius: 50%; background: #10b981; box-shadow: 0 0 5px #10b981;"></span>
                                ${cleanProducts.length.toLocaleString()} Products Synced
                            </span>`;
        html = html.replace(needle, badgeHtml);
    } else {
        html = html.replace(
            /<span id="systemSyncStatusBadge"[\s\S]*?<\/span>/,
            `<span id="systemSyncStatusBadge" style="font-size: 0.72rem; color: #10b981; font-weight: 600; display: inline-flex; align-items: center; gap: 5px; background: rgba(16, 185, 129, 0.1); padding: 4px 8px; border-radius: 3px; border: 1px solid rgba(16, 185, 129, 0.25);" title="All ${cleanProducts.length.toLocaleString()} master products are synced to the system. Scan barcode or type in the scanner box to sell.">
                                <span style="width: 6px; height: 6px; border-radius: 50%; background: #10b981; box-shadow: 0 0 5px #10b981;"></span>
                                ${cleanProducts.length.toLocaleString()} Products Synced
                            </span>`
        );
    }

    fs.writeFileSync(filePath, html, 'utf8');
    console.log(`Updated ${filePath}`);
}

updateHtmlFile(path.join(__dirname, '../index.html'));
updateHtmlFile(path.join(__dirname, '../web/index.html'));

console.log('=== SYNC COMPLETED SUCCESSFULLY ===');
