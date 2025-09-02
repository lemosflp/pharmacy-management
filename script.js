/* ================================
   STORAGE LAYER
   ================================= */

   const STORE_KEY = "pharmaStore.v1";
   const SENSITIVE_KEYS = new Set(["clients", "nfeEntries", "sales"]);
   let passphrase = null; 
   
   const defaultState = {
     suppliers: [],
     products: [],       // {id, code, name, type, cost, salePrice, manufacturer}
     clients: [],        
     purchaseOrders: [], // {poNumber, supplierId, date}
     nfeEntries: [],     // sensitive; {nfeNumber, poNumber, productCode, qty, ts, status}
     inventory: {},      // code -> qty
     sales: [],          // sensitive; {nfceNumber, clientCpf, productCode, qty, unitPrice, total, ts, status}
     settings: { taxRate: 0.18, marginRate: 0.30 }
   };
   
   async function digest(str) {
     const buf = new TextEncoder().encode(str);
     const hash = await crypto.subtle.digest("SHA-256", buf);
     return hash;
   }
   
   async function deriveKey(pass) {
     const salt = new TextEncoder().encode("pharma-salt");
     const baseKey = await crypto.subtle.importKey(
       "raw",
       new TextEncoder().encode(pass),
       "PBKDF2",
       false,
       ["deriveKey"]
     );
     return crypto.subtle.deriveKey(
       { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
       baseKey,
       { name: "AES-GCM", length: 256 },
       false,
       ["encrypt", "decrypt"]
     );
   }
   
   async function encryptJSON(obj) {
     if (!passphrase) return JSON.stringify(obj);
     const iv = crypto.getRandomValues(new Uint8Array(12));
     const key = await deriveKey(passphrase);
     const data = new TextEncoder().encode(JSON.stringify(obj));
     const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
     return JSON.stringify({
       __enc: true,
       iv: Array.from(iv),
       ct: Array.from(new Uint8Array(ct))
     });
   }
   
   async function decryptJSON(str) {
     const parsed = JSON.parse(str);
     if (!parsed || !parsed.__enc) return parsed;
     const key = await deriveKey(passphrase);
     const iv = new Uint8Array(parsed.iv);
     const ct = new Uint8Array(parsed.ct);
     const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
     return JSON.parse(new TextDecoder().decode(pt));
   }
   
   async function loadState() {
     const raw = localStorage.getItem(STORE_KEY);
     if (!raw) return structuredClone(defaultState);
     const container = JSON.parse(raw);
     const state = structuredClone(defaultState);
     // Merge keys, decrypt sensitive ones if needed
     for (const k of Object.keys(container)) {
       if (SENSITIVE_KEYS.has(k)) {
         state[k] = await decryptJSON(container[k]);
       } else {
         state[k] = container[k];
       }
     }
    
     if (container.settings) state.settings = container.settings;
     return state;
   }
   
   async function saveState(state) {
     const container = {};
     for (const [k, v] of Object.entries(state)) {
       if (SENSITIVE_KEYS.has(k)) container[k] = await encryptJSON(v);
       else container[k] = v;
     }
     localStorage.setItem(STORE_KEY, JSON.stringify(container));
   }
   
   /* ================================
      DOMAIN HELPERS
      ================================= */
   
   let STATE = null;
   
   function uid(prefix = "") {
     return prefix + Math.random().toString(36).slice(2, 9);
   }
   
   function calcSalePrice(cost) {
     const { taxRate, marginRate } = STATE.settings;
     const taxed = cost * (1 + Number(taxRate || 0));
     const withMargin = taxed * (1 + Number(marginRate || 0));
     return Number(withMargin.toFixed(2)); // RF04
   }
   
   // SEFAZ mock: succeeds if checksum (hash mod 7) != 0 (simple rule)
   async function sefazValidate(docNumber) {
     const h = await digest(docNumber);
     const mod = new Uint8Array(h)[0] % 7;
     await new Promise(r => setTimeout(r, 250)); // simulate latency
     return mod !== 0;
   }
   
   /* ================================
      UI WIRING
      ================================= */
   
   const $ = (sel) => document.querySelector(sel);
   const $$ = (sel) => Array.from(document.querySelectorAll(sel));
   
   function setTable(el, headers, rows) {
     el.innerHTML = "";
     const thead = document.createElement("thead");
     const trh = document.createElement("tr");
     headers.forEach(h => {
       const th = document.createElement("th"); th.textContent = h; trh.appendChild(th);
     });
     thead.appendChild(trh);
     const tbody = document.createElement("tbody");
     rows.forEach(r => {
       const tr = document.createElement("tr");
       r.forEach(c => {
         const td = document.createElement("td"); td.textContent = c; tr.appendChild(td);
       });
       tbody.appendChild(tr);
     });
     el.appendChild(thead); el.appendChild(tbody);
   }
   
   function refreshKPIs() {
     $("#kpi-products").textContent = STATE.products.length;
     $("#kpi-clients").textContent = STATE.clients.length;
     const today = new Date().toDateString();
     const todaySales = STATE.sales.filter(s => new Date(s.ts).toDateString() === today);
     $("#kpi-sales").textContent = "R$ " + todaySales.reduce((a,b)=>a+b.total,0).toFixed(2);
     const stockValue = STATE.products.reduce((sum, p) => {
       const qty = STATE.inventory[p.code] || 0;
       return sum + qty * p.salePrice;
     }, 0);
     $("#kpi-stock").textContent = "R$ " + stockValue.toFixed(2);
   }
   
   function fillSelects() {
     const poSupplier = $("#poSupplier");
     poSupplier.innerHTML = `<option value="">Fornecedor</option>` + STATE.suppliers.map(s => `<option value="${s.id}">${s.name}</option>`).join("");
     const saleClient = $("#saleClient");
     saleClient.innerHTML = `<option value="">Cliente</option>` + STATE.clients.map(c => `<option value="${c.cpf}">${c.name} (${c.cpf})</option>`).join("");
   }
   
   function renderSuppliers() {
     setTable($("#tableSuppliers"), ["Nome","CNPJ","Endereço","Celular","Email"], STATE.suppliers.map(s => [s.name,s.cnpj,s.address||"",s.phone||"",s.email||""]));
   }
   function renderProducts() {
     setTable($("#tableProducts"), ["Código","Nome","Tipo","Custo","Preço de venda","Fabricante"], STATE.products.map(p => [p.code,p.name,p.type,p.cost.toFixed(2),p.salePrice.toFixed(2),p.manufacturer||""]));
   }
   function renderClients() {
     setTable($("#tableClients"), ["CPF","Nome","Endereço","Celular"], STATE.clients.map(c => [c.cpf,c.name,c.address||"",c.phone||""]));
   }
   function renderPurchases() {
     const poRows = STATE.purchaseOrders.map(po => [`PC ${po.poNumber}`, (STATE.suppliers.find(s=>s.id===po.supplierId)||{}).name || "-", po.date ]);
     const nfeRows = STATE.nfeEntries.map(n => [`NFe ${n.nfeNumber}`, n.poNumber, n.productCode, n.qty, n.status]);
     setTable($("#tablePurchases"), ["Documento","Fornecedor","Produto/Data","Qtd","Status"], [...poRows, ...nfeRows]);
   }
   function renderSales() {
     setTable($("#tableSales"), ["NFCe","Cliente","Produto","Qtd","Unidade","Total","Status","Data"],
       STATE.sales.map(s => [s.nfceNumber, s.clientCpf, s.productCode, s.qty, s.unitPrice.toFixed(2), s.total.toFixed(2), s.status, new Date(s.ts).toLocaleString()]));
   }
   function renderInventory() {
     const rows = STATE.products.map(p => [p.code, p.name, STATE.inventory[p.code] || 0]);
     setTable($("#tableInventory"), ["Código","Produto","Qtd"], rows);
   }
   
   /* ================================
      FORM HANDLERS (RF01..RF10)
      ================================= */
   
   $("#tabs").addEventListener("click", (e) => {
     if (e.target.tagName !== "BUTTON") return;
     $$(".tabs button").forEach(b=>b.classList.remove("active"));
     e.target.classList.add("active");
     $$(".view").forEach(v=>v.classList.remove("active"));
     $("#" + e.target.dataset.tab).classList.add("active");
   });
   
   $("#formSupplier").addEventListener("submit", async (e) => {
     e.preventDefault();
     const f = new FormData(e.target);
     STATE.suppliers.push({ id: uid("sup_"), name: f.get("name"), cnpj: f.get("cnpj"), address: f.get("address"), phone: f.get("phone"), email: f.get("email") });
     await saveState(STATE); renderSuppliers(); fillSelects(); refreshKPIs();
     e.target.reset();
   });
   
   $("#formProduct").addEventListener("submit", async (e) => {
     e.preventDefault();
     const f = new FormData(e.target);
     const cost = Number(f.get("cost"));
     const product = {
       id: uid("prd_"),
       code: f.get("code"),
       name: f.get("name"),
       type: f.get("type"),
       cost,
       salePrice: calcSalePrice(cost), // RF04
       manufacturer: f.get("manufacturer")
     };
     STATE.products.push(product);
     STATE.inventory[product.code] = STATE.inventory[product.code] || 0;
     await saveState(STATE); renderProducts(); renderInventory(); refreshKPIs();
     e.target.reset();
   });
   
   $("#formClient").addEventListener("submit", async (e) => {
     e.preventDefault();
     const f = new FormData(e.target);
     STATE.clients.push({ cpf: f.get("cpf"), name: f.get("name"), address: f.get("address"), phone: f.get("phone") });
     await saveState(STATE); renderClients(); fillSelects(); refreshKPIs();
     e.target.reset();
   });
   
   // RF05
   $("#formPO").addEventListener("submit", async (e) => {
     e.preventDefault();
     const f = new FormData(e.target);
     STATE.purchaseOrders.push({ poNumber: f.get("poNumber"), supplierId: f.get("supplierId"), date: f.get("date") });
     await saveState(STATE); renderPurchases();
     e.target.reset();
   });
   
   // RF06 + RF07
   $("#formNFe").addEventListener("submit", async (e) => {
     e.preventDefault();
     const f = new FormData(e.target);
     const nfeNumber = f.get("nfeNumber");
     const ok = await sefazValidate(nfeNumber); // RNF05 
     const entry = {
       nfeNumber,
       poNumber: f.get("poNumber"),
       productCode: f.get("productCode"),
       qty: Number(f.get("qty")),
       ts: Date.now(),
       status: ok ? "validado" : "rejeitado"
     };
     STATE.nfeEntries.push(entry);
     if (ok) {
       STATE.inventory[entry.productCode] = (STATE.inventory[entry.productCode] || 0) + entry.qty; // RF07
     }
     await saveState(STATE); renderPurchases(); renderInventory(); refreshKPIs();
     e.target.reset();
   });
   
   // RF08 + RF07
   $("#formSale").addEventListener("submit", async (e) => {
     e.preventDefault();
     const f = new FormData(e.target);
     const code = f.get("productCode");
     const qty = Number(f.get("qty"));
     const prd = STATE.products.find(p => p.code === code);
     if (!prd) return alert("Produto não encontrado.");
     const stock = STATE.inventory[code] || 0;
     if (stock < qty) return alert("Estoque insuficiente.");
     const nfceNumber = "NFCe-" + uid();
     const ok = await sefazValidate(nfceNumber); // RNF05 
     const sale = {
       nfceNumber,
       clientCpf: f.get("clientCpf"),
       productCode: code,
       qty,
       unitPrice: prd.salePrice,
       total: Number((prd.salePrice * qty).toFixed(2)),
       ts: Date.now(),
       status: ok ? "validado" : "rejeitado"
     };
     STATE.sales.push(sale);
     if (ok) {
       STATE.inventory[code] = stock - qty; // RF07
     }
     await saveState(STATE); renderSales(); renderInventory(); refreshKPIs();
     e.target.reset();
   });
   
   // RF09
   $("#formSearch").addEventListener("submit", (e) => {
     e.preventDefault();
     const term = (new FormData(e.target).get("term") || "").toLowerCase();
     const results = STATE.products.filter(p =>
       p.name.toLowerCase().includes(term) ||
       p.code.toLowerCase().includes(term) ||
       (p.manufacturer||"").toLowerCase().includes(term)
     );
     setTable($("#tableSearch"), ["Código","Nome","Tipo","Preço","Fabricante"], results.map(p => [p.code,p.name,p.type,p.salePrice.toFixed(2),p.manufacturer||""]));
   });
   
   // RF10
   $("#btnReportSales").addEventListener("click", () => {
     setTable($("#tableReports"), ["NFCe","Cliente","Produto","Qtd","Total","Data"],
       STATE.sales.map(s => [s.nfceNumber, s.clientCpf, s.productCode, s.qty, s.total.toFixed(2), new Date(s.ts).toLocaleString()]));
   });
   $("#btnReportInventory").addEventListener("click", () => {
     const rows = STATE.products.map(p => [p.code, p.name, STATE.inventory[p.code] || 0, (p.salePrice * (STATE.inventory[p.code]||0)).toFixed(2)]);
     setTable($("#tableReports"), ["Código","Produto","Qtd","Valor (R$)"], rows);
   });
   $("#btnReportSuppliers").addEventListener("click", () => {
     setTable($("#tableReports"), ["Nome","CNPJ","Celular","Email"], STATE.suppliers.map(s => [s.name,s.cnpj,s.phone||"",s.email||""]));
   });
   
   // SETTINGS
   $("#formSettings").addEventListener("submit", async (e) => {
     e.preventDefault();
     const f = new FormData(e.target);
     STATE.settings.taxRate = Number(f.get("taxRate") || STATE.settings.taxRate);
     STATE.settings.marginRate = Number(f.get("marginRate") || STATE.settings.marginRate);
     const newPass = f.get("encryptionPass");
     passphrase = newPass || null;
     await saveState(STATE);
     alert("Salvo");
   });
   
   // INIT
   (async function init() {
     STATE = await loadState();
     const remembered = sessionStorage.getItem("pharma.pass");
     if (remembered) passphrase = remembered;
     fillSelects();
     renderSuppliers(); renderProducts(); renderClients(); renderPurchases(); renderSales(); renderInventory();
     refreshKPIs();
   
     const tabs = $("#tabs");
     tabs.addEventListener("click", () => localStorage.setItem("pharma.activeTab", document.querySelector(".tabs button.active").dataset.tab));
     const active = localStorage.getItem("pharma.activeTab");
     if (active) {
       $$(".tabs button").forEach(b => b.classList.toggle("active", b.dataset.tab === active));
       $$(".view").forEach(v => v.classList.toggle("active", v.id === active));
     }
   })();
   