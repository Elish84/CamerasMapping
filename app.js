import { firebaseConfig } from "./firebase-config.js";

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getFirestore,
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

const COLLECTION_NAME = "cameras";
const DEFAULT_CENTER = [31.7683, 35.2137];
const DEFAULT_ZOOM = 17;
const SETTINGS_KEY = "cameraMapSettings";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

const map = L.map("map", {
  zoomControl: true,
  preferCanvas: true,
}).setView(DEFAULT_CENTER, DEFAULT_ZOOM);

const streetLayer = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 20,
  attribution: "&copy; OpenStreetMap contributors",
});

const satelliteLayer = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  {
    maxZoom: 20,
    attribution: "Tiles &copy; Esri",
  }
);

streetLayer.addTo(map);

L.control
  .layers(
    {
      "🗺️ מפה רגילה": streetLayer,
      "🛰️ תצלום אוויר": satelliteLayer,
    },
    {},
    { position: "topleft", collapsed: true }
  )
  .addTo(map);

const els = {
  toast: document.getElementById("toast"),
  settingsBtn: document.getElementById("settingsBtn"),
  locateBtn: document.getElementById("locateBtn"),
  quickCreateCard: document.getElementById("quickCreateCard"),
  selectedCoordsText: document.getElementById("selectedCoordsText"),
  confirmCreateBtn: document.getElementById("confirmCreateBtn"),
  cancelCreateBtn: document.getElementById("cancelCreateBtn"),
  cameraModal: document.getElementById("cameraModal"),
  cameraModalTitle: document.getElementById("cameraModalTitle"),
  cameraForm: document.getElementById("cameraForm"),
  cameraId: document.getElementById("cameraId"),
  createdBy: document.getElementById("createdBy"),
  dateText: document.getElementById("dateText"),
  timeText: document.getElementById("timeText"),
  cameraAzimuth: document.getElementById("cameraAzimuth"),
  fov: document.getElementById("fov"),
  displayRange: document.getElementById("displayRange"),
  houseMarking: document.getElementById("houseMarking"),
  isPtz: document.getElementById("isPtz"),
  confirmSave: document.getElementById("confirmSave"),
  selectedLocationText: document.getElementById("selectedLocationText"),
  changeLocationBtn: document.getElementById("changeLocationBtn"),
  deleteCameraBtn: document.getElementById("deleteCameraBtn"),
  settingsModal: document.getElementById("settingsModal"),
  settingsForm: document.getElementById("settingsForm"),
  defaultUserName: document.getElementById("defaultUserName"),
  defaultFov: document.getElementById("defaultFov"),
  defaultRange: document.getElementById("defaultRange"),
};

let userMarker = null;
let selectedMapPoint = null;
let pendingRelocation = false;
let relocationTempMarker = null;
let editingCameraDoc = null;
const cameraLayers = new Map();

function getSettings() {
  const raw = localStorage.getItem(SETTINGS_KEY);
  if (!raw) {
    return { defaultUserName: "", defaultFov: 45, defaultRange: 35 };
  }
  try {
    const parsed = JSON.parse(raw);
    return {
      defaultUserName: parsed.defaultUserName || "",
      defaultFov: Number(parsed.defaultFov) || 45,
      defaultRange: Number(parsed.defaultRange) || 35,
    };
  } catch {
    return { defaultUserName: "", defaultFov: 45, defaultRange: 35 };
  }
}

function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function loadSettingsIntoForm() {
  const settings = getSettings();
  els.defaultUserName.value = settings.defaultUserName;
  els.defaultFov.value = settings.defaultFov;
  els.defaultRange.value = settings.defaultRange;
}

function resetCameraFlowState() {
  editingCameraDoc = null;
  stopRelocationMode();
  cancelQuickCreate();
  els.cameraForm.reset();
  els.cameraId.value = "";
  els.selectedLocationText.textContent = "—";
}

function showToast(message, duration = 2600) {
  els.toast.textContent = message;
  els.toast.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    els.toast.classList.add("hidden");
  }, duration);
}

function openModal(modal) {
  modal.classList.remove("hidden");
  modal.setAttribute("aria-hidden", "false");
}

function closeModal(modal) {
  modal.classList.add("hidden");
  modal.setAttribute("aria-hidden", "true");
}

function formatLatLng(latlng) {
  return `${latlng.lat.toFixed(6)}, ${latlng.lng.toFixed(6)}`;
}

function nowStrings() {
  const now = new Date();
  const dateText = now.toLocaleDateString("he-IL");
  const timeText = now.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
  return { dateText, timeText };
}

function normalizeAzimuth(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return ((num % 360) + 360) % 360;
}

function metersToLatLng(lat, lng, distanceMeters, bearingDeg) {
  const bearing = (bearingDeg * Math.PI) / 180;
  const latRad = (lat * Math.PI) / 180;
  const metersPerDegLat = 111320;
  const metersPerDegLng = 111320 * Math.cos(latRad);

  const dNorth = Math.cos(bearing) * distanceMeters;
  const dEast = Math.sin(bearing) * distanceMeters;

  return [lat + dNorth / metersPerDegLat, lng + dEast / metersPerDegLng];
}

function buildSectorPoints(lat, lng, azimuth, fov, rangeMeters) {
  const start = azimuth - fov / 2;
  const end = azimuth + fov / 2;
  const steps = Math.max(8, Math.ceil(fov / 6));
  const points = [[lat, lng]];

  for (let i = 0; i <= steps; i += 1) {
    const bearing = start + ((end - start) * i) / steps;
    points.push(metersToLatLng(lat, lng, rangeMeters, bearing));
  }

  points.push([lat, lng]);
  return points;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function makePopupHtml(camera) {
  const house = camera.houseMarking?.trim() || "—";
  const createdBy = camera.createdBy?.trim() || "לא הוזן";
  return `
    <div class="camera-popup">
      <h3>📷 מצלמה</h3>
      <div class="row"><strong>שם:</strong> ${escapeHtml(createdBy)}</div>
      <div class="row"><strong>תאריך:</strong> ${escapeHtml(camera.dateText || "—")}</div>
      <div class="row"><strong>שעה:</strong> ${escapeHtml(camera.timeText || "—")}</div>
      <div class="row"><strong>סוג:</strong> ${camera.isPtz ? "PTZ" : "רגילה"}</div>
      <div class="row"><strong>זווית:</strong> ${Number(camera.cameraAzimuth) || 0}°</div>
      <div class="row"><strong>שדה ראייה:</strong> ${Number(camera.fov) || 0}°</div>
      <div class="row"><strong>עיטור בית:</strong> ${escapeHtml(house)}</div>
      <div class="row"><strong>מיקום:</strong> ${camera.lat.toFixed(6)}, ${camera.lng.toFixed(6)}</div>
      <div class="actions">
        <button type="button" class="secondary-btn popup-edit-btn" data-camera-id="${camera.id}">✏️ ערוך מצלמה</button>
      </div>
    </div>
  `;
}

function removeCameraLayer(cameraId) {
  const existing = cameraLayers.get(cameraId);
  if (!existing) return;
  existing.group.remove();
  cameraLayers.delete(cameraId);
}

function bindPopupEditAction(layer, camera) {
  layer.on("popupopen", (event) => {
    const popupEl = event.popup.getElement();
    const btn = popupEl?.querySelector(".popup-edit-btn");
    if (!btn) return;

    L.DomEvent.disableClickPropagation(popupEl);
    L.DomEvent.disableScrollPropagation(popupEl);

    btn.onclick = (domEvent) => {
      domEvent.preventDefault();
      domEvent.stopPropagation();
      const latest = cameraLayers.get(camera.id)?.data || camera;
      closeAllOpenPopups();
      openEditFlow(latest);
    };
  });
}

function renderCamera(camera) {
  removeCameraLayer(camera.id);

  const marker = L.marker([camera.lat, camera.lng], {
    title: camera.isPtz ? "מצלמת PTZ" : "מצלמה",
    draggable: false,
  });

  const polygon = L.polygon(
    buildSectorPoints(
      camera.lat,
      camera.lng,
      normalizeAzimuth(camera.cameraAzimuth),
      Number(camera.fov) || 45,
      Number(camera.displayRange) || 35
    ),
    {
      color: camera.isPtz ? "#f59e0b" : "#22c55e",
      weight: 2,
      fillOpacity: 0.18,
    }
  );

  const group = L.layerGroup([polygon, marker]).addTo(map);
  const popupHtml = makePopupHtml(camera);

  marker.bindPopup(popupHtml);
  polygon.bindPopup(popupHtml);

  bindPopupEditAction(marker, camera);
  bindPopupEditAction(polygon, camera);

  marker.on("click", () => marker.openPopup());
  polygon.on("click", () => polygon.openPopup());

  cameraLayers.set(camera.id, { group, marker, polygon, data: camera });
}

function fillCameraForm({ mode, latlng, camera = null }) {
  const settings = getSettings();
  const current = nowStrings();

  els.cameraModalTitle.textContent = mode === "edit" ? "ערוך מצלמה" : "צור מצלמה";
  els.cameraId.value = camera?.id || "";
  els.createdBy.value = camera?.createdBy ?? settings.defaultUserName ?? "";
  els.dateText.value = camera?.dateText || current.dateText;
  els.timeText.value = camera?.timeText || current.timeText;
  els.cameraAzimuth.value = camera?.cameraAzimuth ?? 0;
  els.fov.value = camera?.fov ?? settings.defaultFov;
  els.displayRange.value = camera?.displayRange ?? settings.defaultRange;
  els.houseMarking.value = camera?.houseMarking ?? "";
  els.isPtz.checked = Boolean(camera?.isPtz);
  els.confirmSave.checked = false;
  els.deleteCameraBtn.classList.toggle("hidden", mode !== "edit");

  const effectiveLatLng = latlng || (camera ? { lat: camera.lat, lng: camera.lng } : null);
  if (effectiveLatLng) {
    selectedMapPoint = L.latLng(effectiveLatLng.lat, effectiveLatLng.lng);
    els.selectedLocationText.textContent = formatLatLng(selectedMapPoint);
  } else {
    selectedMapPoint = null;
    els.selectedLocationText.textContent = "—";
  }

  editingCameraDoc = mode === "edit" ? camera : null;
}

function startRelocationMode() {
  pendingRelocation = true;
  showToast("מצב בחירת מיקום חדש פעיל. הקש/י על המפה לבחירת המיקום החדש.");
  closeModal(els.cameraModal);
}

function stopRelocationMode() {
  pendingRelocation = false;
  if (relocationTempMarker) {
    map.removeLayer(relocationTempMarker);
    relocationTempMarker = null;
  }
}

function openCreateFlow(latlng) {
  fillCameraForm({ mode: "create", latlng });
  openModal(els.cameraModal);
}

function openEditFlow(camera) {
  fillCameraForm({ mode: "edit", camera });
  openModal(els.cameraModal);
}

function addUserMarker(latlng) {
  if (userMarker) {
    userMarker.setLatLng(latlng);
    return;
  }
  userMarker = L.circleMarker(latlng, {
    radius: 8,
    color: "#3b82f6",
    fillColor: "#60a5fa",
    fillOpacity: 0.9,
    weight: 2,
  }).addTo(map);
  userMarker.bindPopup("המיקום שלי");
}

function locateUser(centerMap = true) {
  if (!navigator.geolocation) {
    showToast("הדפדפן לא תומך באיכון.");
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (position) => {
      const latlng = L.latLng(position.coords.latitude, position.coords.longitude);
      addUserMarker(latlng);
      if (centerMap) map.setView(latlng, 18);
    },
    () => {
      showToast("לא התקבלה הרשאת מיקום. מוצגת מפה כללית.");
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
  );
}

function beginQuickCreate(latlng) {
  selectedMapPoint = latlng;
  els.selectedCoordsText.textContent = formatLatLng(latlng);
  els.quickCreateCard.classList.remove("hidden");
}

function cancelQuickCreate() {
  selectedMapPoint = null;
  els.quickCreateCard.classList.add("hidden");
}

function closeAllOpenPopups() {
  map.closePopup();
}

async function handleCameraSubmit(event) {
  event.preventDefault();

  if (!selectedMapPoint) {
    showToast("לא נבחר מיקום למצלמה.");
    return;
  }

  const payload = {
    lat: selectedMapPoint.lat,
    lng: selectedMapPoint.lng,
    createdBy: els.createdBy.value.trim(),
    dateText: els.dateText.value,
    timeText: els.timeText.value,
    cameraAzimuth: normalizeAzimuth(els.cameraAzimuth.value),
    fov: Math.max(1, Math.min(180, Number(els.fov.value) || 45)),
    displayRange: Math.max(5, Math.min(500, Number(els.displayRange.value) || 35)),
    houseMarking: els.houseMarking.value.trim(),
    isPtz: els.isPtz.checked,
    updatedAt: serverTimestamp(),
  };

  try {
    if (els.cameraId.value) {
      await updateDoc(doc(db, COLLECTION_NAME, els.cameraId.value), payload);
      showToast("המצלמה עודכנה בהצלחה.");
    } else {
      await addDoc(collection(db, COLLECTION_NAME), {
        ...payload,
        createdAt: serverTimestamp(),
      });
      showToast("המצלמה נוספה בהצלחה.");
    }

    closeAllOpenPopups();
    closeModal(els.cameraModal);
    resetCameraFlowState();
  } catch (error) {
    console.error(error);
    showToast("שמירת המצלמה נכשלה. בדוק/י את הגדרות Firebase.", 4000);
  }
}

async function handleDeleteCamera() {
  const cameraId = els.cameraId.value;
  if (!cameraId) return;
  const ok = window.confirm("למחוק את המצלמה הזו?");
  if (!ok) return;

  try {
    await deleteDoc(doc(db, COLLECTION_NAME, cameraId));
    closeAllOpenPopups();
    closeModal(els.cameraModal);
    resetCameraFlowState();
    showToast("המצלמה נמחקה.");
  } catch (error) {
    console.error(error);
    showToast("מחיקת המצלמה נכשלה.", 4000);
  }
}

function bindGlobalEvents() {
  els.settingsBtn.addEventListener("click", () => {
    loadSettingsIntoForm();
    openModal(els.settingsModal);
  });

  els.locateBtn.addEventListener("click", () => locateUser(true));

  document.querySelectorAll("[data-close]").forEach((node) => {
    node.addEventListener("click", () => {
      const targetId = node.getAttribute("data-close");
      const modal = document.getElementById(targetId);
      if (modal) closeModal(modal);
      if (targetId === "cameraModal") {
        if (!els.cameraId.value) cancelQuickCreate();
        stopRelocationMode();
      }
    });
  });

  els.confirmCreateBtn.addEventListener("click", () => {
    if (!selectedMapPoint) return;
    els.quickCreateCard.classList.add("hidden");
    openCreateFlow(selectedMapPoint);
  });

  els.cancelCreateBtn.addEventListener("click", cancelQuickCreate);
  els.cameraForm.addEventListener("submit", handleCameraSubmit);
  els.deleteCameraBtn.addEventListener("click", handleDeleteCamera);

  els.changeLocationBtn.addEventListener("click", () => {
    startRelocationMode();
  });

  els.settingsForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const settings = {
      defaultUserName: els.defaultUserName.value.trim(),
      defaultFov: Math.max(1, Math.min(180, Number(els.defaultFov.value) || 45)),
      defaultRange: Math.max(5, Math.min(500, Number(els.defaultRange.value) || 35)),
    };
    saveSettings(settings);
    closeModal(els.settingsModal);
    showToast("ההגדרות נשמרו.");
  });

  map.on("click", (event) => {
    if (pendingRelocation) {
      selectedMapPoint = event.latlng;
      if (relocationTempMarker) map.removeLayer(relocationTempMarker);
      relocationTempMarker = L.marker(event.latlng).addTo(map);
      if (editingCameraDoc) {
        fillCameraForm({ mode: "edit", camera: editingCameraDoc, latlng: event.latlng });
      } else {
        fillCameraForm({ mode: "create", latlng: event.latlng });
      }
      pendingRelocation = false;
      openModal(els.cameraModal);
      return;
    }

    beginQuickCreate(event.latlng);
  });
}

function subscribeToCameras() {
  const q = query(collection(db, COLLECTION_NAME), orderBy("createdAt", "desc"));
  onSnapshot(
    q,
    (snapshot) => {
      const seen = new Set();
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const camera = {
          id: docSnap.id,
          lat: Number(data.lat),
          lng: Number(data.lng),
          createdBy: data.createdBy || "",
          dateText: data.dateText || "",
          timeText: data.timeText || "",
          cameraAzimuth: Number(data.cameraAzimuth) || 0,
          fov: Number(data.fov) || 45,
          displayRange: Number(data.displayRange) || 35,
          houseMarking: data.houseMarking || "",
          isPtz: Boolean(data.isPtz),
        };
        if (!Number.isFinite(camera.lat) || !Number.isFinite(camera.lng)) return;
        renderCamera(camera);
        seen.add(camera.id);
      });

      Array.from(cameraLayers.keys()).forEach((cameraId) => {
        if (!seen.has(cameraId)) removeCameraLayer(cameraId);
      });
    },
    (error) => {
      console.error(error);
      showToast("טעינת המצלמות נכשלה. ייתכן ש-Firebase config או rules אינם תקינים.", 4500);
    }
  );
}

bindGlobalEvents();
loadSettingsIntoForm();
locateUser(true);
subscribeToCameras();
