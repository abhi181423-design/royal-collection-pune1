const SPREADSHEET_ID = "1iV2rqg4QrjW5YLhXqHRZG1X6T74c9mFuAobRtorOR1I";
const SHEET_PUBHTML_URL =
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vRgu9jcmU-GHJvDrktXsS2Bve11G4bYZmGiB2WWSpSREYGwm9pHNR3hSPTd4oRsD0nuJqx2h_MND1c9/pubhtml";
const SHEET_CSV_URL = SHEET_PUBHTML_URL.replace(/\/pubhtml(\?.*)?$/, "/pub?output=csv");

let allProducts = [];
let selectedFilter = "All";
let selectedCategory = "";
let selectedSubgroup = "All";
let searchQuery = "";

const categoryGridEl = document.getElementById("category-grid");
const explorerTitleEl = document.getElementById("explorer-title");
const explorerBadgeEl = document.getElementById("explorer-badge");
const explorerInsightsEl = document.getElementById("explorer-insights");
const subcategoryTabsEl = document.getElementById("subcategory-tabs");
const productsGridEl = document.getElementById("products-grid");
const searchInputEl = document.getElementById("search-input");
const resetFiltersBtn = document.getElementById("reset-filters-btn");

function isValidImageUrl(val) {
  return /^https?:\/\/\S+/i.test(String(val || "").trim());
}

function formatPriceValue(rawPrice) {
  if (rawPrice === undefined || rawPrice === null || String(rawPrice).trim() === "") {
    return "Price on Request";
  }
  const str = String(rawPrice).trim();
  const numeric = Number(str.replace(/[^0-9.]/g, ""));
  if (!Number.isNaN(numeric) && numeric > 0) {
    return `₹${numeric.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  }
  return str;
}

function parseCSVRows(csvText) {
  const rows = [];
  let currentRow = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];

    if (ch === '"') {
      if (inQuotes && next === '"') {
        currentCell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      currentRow.push(currentCell.trim());
      currentCell = "";
    } else if ((ch === "\n" || ch === "\r") && !inQuotes) {
      if (ch === "\r" && next === "\n") i++;
      currentRow.push(currentCell.trim());
      if (currentRow.some((cell) => cell !== "")) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentCell = "";
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    if (currentRow.some((cell) => cell !== "")) {
      rows.push(currentRow);
    }
  }

  return rows;
}

function parseHTMLTableRows(htmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlText, "text/html");
  const tables = Array.from(doc.querySelectorAll("table"));

  for (const table of tables) {
    const rows = Array.from(table.querySelectorAll("tr"))
      .map((tr) =>
        Array.from(tr.querySelectorAll("th, td")).map((cell) => cell.textContent.trim())
      )
      .filter((row) => row.some((val) => val !== ""));

    const hasExpectedHeader = rows.some((r) =>
      r.some((c) => {
        const lower = c.toLowerCase();
        return lower === "id" || lower === "color_name" || lower === "size available";
      })
    );
    if (hasExpectedHeader) return rows;
  }

  return [];
}

function normalizeRecords(matrix) {
  if (!matrix || matrix.length < 2) return [];

  let headerRowIndex = 0;
  for (let r = 0; r < Math.min(matrix.length, 6); r++) {
    const lowered = matrix[r].map((c) => c.trim().toLowerCase());
    if (lowered.includes("name") || lowered.includes("id") || lowered.includes("category")) {
      headerRowIndex = r;
      break;
    }
  }

  const headers = matrix[headerRowIndex].map((h) =>
    h
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
  );

  const items = [];

  for (let i = headerRowIndex + 1; i < matrix.length; i++) {
    const rawRow = [...matrix[i]];
    if (!rawRow.some((cell) => cell && cell.trim() !== "")) continue;

    if (rawRow.length > headers.length && headers.length > 0) {
      const extra = rawRow.slice(headers.length - 1).filter(Boolean).join(", ");
      rawRow.splice(headers.length - 1, rawRow.length - (headers.length - 1), extra);
    }

    const obj = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = (rawRow[idx] ?? "").trim();
    });

    const id = obj.id || "";
    const name = obj.name || obj.product_name || obj.item_name || "";
    const category = obj.category || "";

    if (!name && !category) continue;

    const rawImage = obj.image || obj.image_url || obj.photo || "";
    const image = isValidImageUrl(rawImage) ? rawImage : "";

    const rawPrice = obj.price || obj.rate || obj.amount || "";
    const color = obj.color_name || obj.color || "";
    const sizeAvailable = obj.size_available || obj.sizes || obj.size || "";

    items.push({
      id: id || `RC-${String(i).padStart(3, "0")}`,
      name: name || category,
      category: category || "General",
      priceDisplay: formatPriceValue(rawPrice),
      badge: obj.badge || "",
      color,
      image,
      description: obj.description || "",
      sizeAvailable: sizeAvailable || "Ask for Sizes"
    });
  }

  return items;
}

function parseGvizResponse(rawText) {
  const match = rawText.match(/google\.visualization\.Query\.setResponse\(([\s\S]*)\);?\s*$/);
  if (!match) return [];
  const data = JSON.parse(match[1]);
  if (!data.table || !Array.isArray(data.table.rows)) return [];

  const cols = (data.table.cols || []).map((c) => (c.label || c.id || "").trim());
  const rows = data.table.rows.map((r) =>
    (r.c || []).map((cell) => {
      if (!cell) return "";
      return cell.f !== undefined && cell.f !== null ? String(cell.f) : String(cell.v ?? "");
    })
  );

  return normalizeRecords([cols, ...rows]);
}

function fetchViaGvizJsonp(sheetName = "Sheet1", timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const callbackName = `rcGvizCb_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const script = document.createElement("script");
    const url =
      `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq` +
      `?sheet=${encodeURIComponent(sheetName)}&tqx=out:json;responseHandler:${callbackName}&_=${Date.now()}`;

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("GViz JSONP timeout"));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      if (script.parentNode) script.parentNode.removeChild(script);
      delete window[callbackName];
    }

    window[callbackName] = (payload) => {
      cleanup();
      try {
        if (!payload || !payload.table) {
          resolve([]);
          return;
        }
        const cols = (payload.table.cols || []).map((c) => (c.label || c.id || "").trim());
        const rows = (payload.table.rows || []).map((r) =>
          (r.c || []).map((cell) => {
            if (!cell) return "";
            return cell.f !== undefined && cell.f !== null ? String(cell.f) : String(cell.v ?? "");
          })
        );
        resolve(normalizeRecords([cols, ...rows]));
      } catch (e) {
        reject(e);
      }
    };

    script.onerror = () => {
      cleanup();
      reject(new Error("GViz JSONP script error"));
    };

    script.src = url;
    document.body.appendChild(script);
  });
}

async function fetchTextWithTimeout(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSpreadsheetInventory() {
  // 1. Try Google Visualization JSONP (avoids fetch CORS blocks when sheet is accessible)
  try {
    const gvizItems = await fetchViaGvizJsonp("Sheet1");
    if (gvizItems.length > 0) {
      allProducts = gvizItems;
      render();
      return;
    }
  } catch (err) {
    console.warn("GViz JSONP failed:", err.message);
  }

  // 2. Try /pub?output=csv and /pubhtml via fetch
  const bust = `_=${Date.now()}`;
  const csvUrl = `${SHEET_CSV_URL}${SHEET_CSV_URL.includes("?") ? "&" : "?"}${bust}`;
  const htmlUrl = `${SHEET_PUBHTML_URL}${SHEET_PUBHTML_URL.includes("?") ? "&" : "?"}${bust}`;

  for (const url of [csvUrl, htmlUrl]) {
    try {
      const text = await fetchTextWithTimeout(url);
      const trimmed = text.trim();
      let parsed = [];
      if (trimmed.startsWith("google.visualization.Query.setResponse")) {
        parsed = parseGvizResponse(trimmed);
      } else if (trimmed.startsWith("<!DOCTYPE") || trimmed.startsWith("<html") || trimmed.includes("<table")) {
        parsed = normalizeRecords(parseHTMLTableRows(trimmed));
      } else {
        parsed = normalizeRecords(parseCSVRows(trimmed));
      }

      if (parsed.length > 0) {
        allProducts = parsed;
        render();
        return;
      }
    } catch (err) {
      console.warn("Fetch failed for:", url, err.message);
    }
  }

  allProducts = [];
  render();
}

function getFilteredProducts() {
  const q = searchQuery.trim().toLowerCase();
  return allProducts.filter((item) => {
    const matchesFilter =
      selectedFilter === "All" ||
      item.category.toLowerCase().includes(selectedFilter.toLowerCase()) ||
      item.name.toLowerCase().includes(selectedFilter.toLowerCase());

    const matchesSearch =
      !q ||
      item.id.toLowerCase().includes(q) ||
      item.name.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      item.color.toLowerCase().includes(q) ||
      item.badge.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.sizeAvailable.toLowerCase().includes(q);

    return matchesFilter && matchesSearch;
  });
}

function renderCategories(items) {
  const categories = Array.from(new Set(items.map((p) => p.category)));

  if (categories.length === 0) {
    selectedCategory = "";
    categoryGridEl.innerHTML = `<p style="color: var(--ink-muted);">No product rows synced from the spreadsheet right now.</p>`;
    return;
  }

  if (!categories.includes(selectedCategory)) {
    selectedCategory = categories[0];
  }

  categoryGridEl.innerHTML = categories
    .map((cat) => {
      const catItems = items.filter((p) => p.category === cat);
      const stylesList = Array.from(new Set(catItems.map((i) => i.name)));
      const isSelected = cat === selectedCategory;

      return `
        <button
          type="button"
          class="category-card ${isSelected ? "selected" : ""}"
          data-category="${cat}"
          aria-pressed="${isSelected}"
        >
          <div class="category-top">
            <span class="category-icon">✦</span>
            <span class="category-count">${catItems.length} ${catItems.length === 1 ? "item" : "items"}</span>
          </div>
          <div>
            <h4>${cat}</h4>
            <p class="category-sub-preview">${stylesList.join(" • ")}</p>
          </div>
        </button>
      `;
    })
    .join("");

  categoryGridEl.querySelectorAll(".category-card").forEach((card) => {
    card.addEventListener("click", () => {
      selectedCategory = card.dataset.category;
      selectedSubgroup = "All";
      render();
      document.getElementById("category-explorer").scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  });
}

function renderExplorer(items) {
  if (!selectedCategory) {
    explorerTitleEl.textContent = "Unable to Sync Spreadsheet Data";
    explorerBadgeEl.textContent = "Check Sheet Sharing / Publish";
    explorerInsightsEl.textContent =
      "In Google Sheets, click Share -> General access -> 'Anyone with the link' (Viewer) and File -> Share -> Publish to web, then refresh.";
    subcategoryTabsEl.innerHTML = "";
    productsGridEl.innerHTML = "";
    return;
  }

  const catItems = items.filter((p) => p.category === selectedCategory);
  const styleTabs = Array.from(new Set(["All", ...catItems.map((p) => p.name)]));

  if (!styleTabs.includes(selectedSubgroup)) {
    selectedSubgroup = "All";
  }

  const colorsAvailable = Array.from(new Set(catItems.map((p) => p.color).filter(Boolean)));
  explorerTitleEl.textContent = selectedCategory;
  explorerBadgeEl.textContent = `${catItems.length} ${catItems.length === 1 ? "Item" : "Items"}`;
  explorerInsightsEl.textContent =
    colorsAvailable.length > 0
      ? `Styles: ${styleTabs.slice(1).join(", ")} • Colors: ${colorsAvailable.join(", ")}`
      : `Styles: ${styleTabs.slice(1).join(", ")}`;

  subcategoryTabsEl.innerHTML = styleTabs
    .map((styleName) => {
      const count =
        styleName === "All"
          ? catItems.length
          : catItems.filter((item) => item.name === styleName).length;
      const isActive = styleName === selectedSubgroup;
      return `
        <button
          type="button"
          class="sub-tab ${isActive ? "active" : ""}"
          role="tab"
          aria-selected="${isActive}"
          data-subgroup="${styleName}"
        >
          ${styleName} (${count})
        </button>
      `;
    })
    .join("");

  subcategoryTabsEl.querySelectorAll(".sub-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      selectedSubgroup = tab.dataset.subgroup;
      renderExplorer(items);
    });
  });

  const visibleItems =
    selectedSubgroup === "All"
      ? catItems
      : catItems.filter((item) => item.name === selectedSubgroup);

  if (visibleItems.length === 0) {
    productsGridEl.innerHTML = `<p style="color: var(--ink-muted); padding: 1rem 0;">No items found.</p>`;
    return;
  }

  productsGridEl.innerHTML = visibleItems
    .map((item) => {
      const waMessage = encodeURIComponent(
        `Hello Royal Collection (Nitin Terkar), I'd like to inquire about ${item.name} (${item.id}, Category: ${item.category}${item.color ? ", Color: " + item.color : ""}, Size: ${item.sizeAvailable}, ${item.priceDisplay}).`
      );

      return `
        <article class="product-card">
          <div class="product-img-wrap">
            ${
              item.image
                ? `<img src="${item.image}" alt="${item.name} - ${item.color}" loading="lazy" />`
                : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:#e5b84b;font-family:'Cinzel',serif;padding:1rem;text-align:center;">ROYAL COLLECTION</div>`
            }
            ${item.badge ? `<span class="product-badge-tag">${item.badge}</span>` : ""}
            <span class="product-id-tag">${item.id}</span>
          </div>
          <div class="product-body">
            <div class="product-meta-top">
              <span class="category-label">${item.category}</span>
              ${item.color ? `<span class="color-pill">${item.color}</span>` : ""}
            </div>
            <h5 class="product-title">${item.name}</h5>
            ${item.description ? `<p class="product-desc">${item.description}</p>` : ""}
            <div class="product-price">${item.priceDisplay}</div>
            <div class="product-specs">
              <strong>Size Available:</strong> ${item.sizeAvailable}
            </div>
            <div class="product-footer">
              <a
                href="https://wa.me/919763743231?text=${waMessage}"
                target="_blank"
                rel="noopener noreferrer"
                class="btn btn-inquire"
              >
                Inquire on WhatsApp
              </a>
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

function render() {
  const filtered = getFilteredProducts();
  renderCategories(filtered);
  renderExplorer(filtered);
}

searchInputEl.addEventListener("input", (e) => {
  searchQuery = e.target.value;
  render();
});

document.querySelectorAll(".pill").forEach((pill) => {
  pill.addEventListener("click", () => {
    document.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    pill.classList.add("active");
    selectedFilter = pill.dataset.filter;
    render();
  });
});

resetFiltersBtn.addEventListener("click", () => {
  searchQuery = "";
  searchInputEl.value = "";
  selectedFilter = "All";
  selectedSubgroup = "All";
  document.querySelectorAll(".pill").forEach((p) => {
    p.classList.toggle("active", p.dataset.filter === "All");
  });
  render();
});

render();
fetchSpreadsheetInventory();