import { ArboraViewer } from './scene/ArboraViewer.js';
import {
  COMPONENT_DATA,
  COMPONENT_IDS,
  SUBSYSTEMS,
  TOUR_STOPS,
  STORY_CHAPTERS,
  TECH_STEPS,
  FSM_MODES,
} from './data/components.js';

const TECH_ORDER = Object.keys(TECH_STEPS);
const PANORAMA_STORAGE_KEY = 'arbora_guard_panorama';

function readStoredPanorama(defaultVal) {
  try {
    const raw = window.localStorage.getItem(PANORAMA_STORAGE_KEY);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch {
    // Ignore storage access restrictions
  }
  return defaultVal;
}

function saveStoredPanorama(val) {
  try {
    window.localStorage.setItem(PANORAMA_STORAGE_KEY, val ? '1' : '0');
  } catch {
    // Ignore storage access restrictions
  }
}

// DOM References
const canvas = document.getElementById('webgl-canvas');
const stageWrap = document.getElementById('stage-wrap');
const storyPane = document.getElementById('main-content');
const loaderOverlay = document.getElementById('loader-overlay');
const loadProgress = document.getElementById('load-progress');
const loaderPct = document.getElementById('loader-pct');
const loaderStatus = document.getElementById('loader-status');

const hoverTooltip = document.getElementById('hover-tooltip');
const tooltipSub = document.getElementById('tooltip-sub');
const tooltipId = document.getElementById('tooltip-id');
const tooltipName = document.getElementById('tooltip-name');
const tooltipDesc = document.getElementById('tooltip-desc');

const detailPanel = document.getElementById('detail-panel');
const detailTitle = document.getElementById('detail-title');
const detailSubsystem = document.getElementById('detail-subsystem');
const detailObjectId = document.getElementById('detail-object-id');
const detailSummary = document.getElementById('detail-summary');
const detailSpecs = document.getElementById('detail-specs');
const detailInterface = document.getElementById('detail-interface');
const detailRole = document.getElementById('detail-role');
const btnDetailClose = document.getElementById('btn-detail-close');
const btnDetailPrev = document.getElementById('btn-detail-prev');
const btnDetailNext = document.getElementById('btn-detail-next');

const tourCard = document.getElementById('tour-card');
const tourStepBadge = document.getElementById('tour-step-badge');
const tourTitle = document.getElementById('tour-title');
const tourDesc = document.getElementById('tour-desc');
const tourDots = document.getElementById('tour-dots');
const btnTour = document.getElementById('btn-tour');
const labelTour = document.getElementById('label-tour');
const btnTourPrev = document.getElementById('btn-tour-prev');
const btnTourNext = document.getElementById('btn-tour-next');
const btnTourStop = document.getElementById('btn-tour-stop');

const btnToggleOpen = document.getElementById('btn-toggle-open');
const labelToggleOpen = document.getElementById('label-toggle-open');
const btnPanorama = document.getElementById('btn-panorama');
const btnHeroOpen = document.getElementById('btn-hero-open');
const btnFinalTour = document.getElementById('btn-final-tour');
const subsystemSelect = document.getElementById('subsystem-select');
const mobileSubsystemSelect = document.getElementById('mobile-subsystem-select');
const btnAutoRotate = document.getElementById('btn-auto-rotate');
const labelAutoRotate = document.getElementById('label-auto-rotate');
const btnMobileRotate = document.getElementById('btn-mobile-rotate');
const btnResetCam = document.getElementById('btn-reset-cam');

const btnHamburger = document.getElementById('btn-hamburger');
const mobileMenu = document.getElementById('mobile-menu');
const mobileMenuBackdrop = document.getElementById('mobile-menu-backdrop');
const btnCloseMobileMenu = document.getElementById('btn-close-mobile-menu');

const techTabs = Array.from(document.querySelectorAll('.tech-tab'));
const techPanes = Array.from(document.querySelectorAll('[data-tech-pane]'));
const btnTechPrev = document.getElementById('btn-tech-prev');
const btnTechNext = document.getElementById('btn-tech-next');
const techStepCount = document.getElementById('tech-step-count');
const fsmButtons = Array.from(document.querySelectorAll('.fsm-btn'));
const allNavLinks = Array.from(document.querySelectorAll('[data-nav]'));

// App State
const isMobileViewport = () => window.innerWidth <= 900;
let isExploded = false;
let activeLayer = 'all';
let selectedComponentId = null;
let autoRotatePaused = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let panoramaOn = readStoredPanorama(!isMobileViewport());
let tourActive = false;
let tourIndex = 0;
let tourTimer = null;
let currentChapter = 'beranda';
let currentTechStep = 'trimodal';

// Sync right-column panel mode (ensures strictly ONE major panel visible at a time)
function syncPanelLayout() {
  const hasRight = Boolean(selectedComponentId) || tourActive;
  document.body.classList.toggle('has-right-panel', hasRight);
  // Trigger crisp immediate ResizeObserver / WebGL viewport sync after grid swap
  requestAnimationFrame(() => viewer.resizeToContainer());
}

function setActiveNavLink(chapterId) {
  allNavLinks.forEach((link) => {
    const active = link.dataset.nav === chapterId;
    link.classList.toggle('is-active', active);
    if (link.closest('nav')) {
      link.setAttribute('aria-current', active ? 'true' : 'false');
    }
  });
}

// Mobile Hamburger Drawer
function openMobileMenu() {
  mobileMenu.hidden = false;
  mobileMenuBackdrop.hidden = false;
  btnHamburger.setAttribute('aria-expanded', 'true');
  btnCloseMobileMenu.focus({ preventScroll: true });
}

function closeMobileMenu() {
  mobileMenu.hidden = true;
  mobileMenuBackdrop.hidden = true;
  btnHamburger.setAttribute('aria-expanded', 'false');
}

// Level 1 Hover Tooltip
function positionTooltip(clientX, clientY) {
  const pad = 12;
  const tw = hoverTooltip.offsetWidth || 280;
  const th = hoverTooltip.offsetHeight || 100;
  let x = clientX + 16;
  let y = clientY + 16;
  if (x + tw + pad > window.innerWidth) x = clientX - tw - 16;
  if (y + th + pad > window.innerHeight) y = clientY - th - 16;
  x = Math.max(pad, x);
  y = Math.max(66, y);
  hoverTooltip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
}

function showTooltip(id, x, y) {
  if (!id || !COMPONENT_DATA[id]) {
    hoverTooltip.hidden = true;
    return;
  }
  const comp = COMPONENT_DATA[id];
  const sub = SUBSYSTEMS[comp.subsystem] || SUBSYSTEMS.all;
  tooltipSub.textContent = sub.label;
  tooltipId.textContent = comp.id;
  tooltipName.textContent = comp.name;
  tooltipDesc.textContent = comp.level1;
  hoverTooltip.hidden = false;
  positionTooltip(x, y);
}

// Level 2 Detail Panel
function openDetailPanel(id) {
  const comp = COMPONENT_DATA[id];
  if (!comp) return;

  if (tourActive) stopTour(false);
  selectedComponentId = id;
  hoverTooltip.hidden = true;

  if (comp.requiresOpen && !isExploded) {
    syncOpenToggle(true, false);
  }

  const sub = SUBSYSTEMS[comp.subsystem] || SUBSYSTEMS.all;
  detailSubsystem.textContent = sub.label;
  detailObjectId.textContent = comp.id;
  detailTitle.textContent = comp.name;
  detailSummary.textContent = comp.level1;
  detailSpecs.textContent = comp.specs;
  detailInterface.textContent = comp.interface;
  detailRole.textContent = comp.role;

  detailPanel.hidden = false;
  syncPanelLayout();
  detailTitle.focus({ preventScroll: true });
}

function closeDetailPanel(returnCam = true) {
  if (!selectedComponentId) return;
  selectedComponentId = null;
  detailPanel.hidden = true;
  viewer.clearSelection(returnCam);
  const showLora = currentChapter === 'teknologi' && currentTechStep === 'lora';
  viewer.setLoraSignalVisible(showLora || activeLayer === 'comms');
  syncPanelLayout();
}

function stepDetail(delta) {
  const pool =
    activeLayer === 'all'
      ? COMPONENT_IDS
      : COMPONENT_IDS.filter((id) => COMPONENT_DATA[id].subsystem === activeLayer);
  const idx = pool.indexOf(selectedComponentId);
  const nextId = pool[(idx + delta + pool.length) % pool.length];
  if (nextId) viewer.focusComponent(nextId, true);
}

// Closed / Open (Exploded View) Sync with Auto-Framing Bounding Box
function syncOpenToggle(open, shouldAutoFrame = false) {
  isExploded = Boolean(open);
  viewer.setExploded(isExploded, shouldAutoFrame);
  btnToggleOpen.setAttribute('aria-pressed', String(isExploded));
  labelToggleOpen.textContent = isExploded ? 'Tertutup' : 'Terbuka';
  if (btnHeroOpen) {
    btnHeroOpen.textContent = isExploded ? 'Tutup Casing' : 'Lihat Isi Perangkat';
  }
}

// Panorama Toggle
function syncPanorama(enabled, persist = true) {
  panoramaOn = Boolean(enabled);
  viewer.setPanorama(panoramaOn);
  btnPanorama.setAttribute('aria-pressed', String(panoramaOn));
  if (persist) saveStoredPanorama(panoramaOn);
}

// Subsystem Filter Sync (Desktop & Mobile Selects)
function setLayer(layerId) {
  activeLayer = layerId || 'all';
  subsystemSelect.value = activeLayer;
  mobileSubsystemSelect.value = activeLayer;
  viewer.setSubsystemLayer(activeLayer);
  if (activeLayer !== 'all' && activeLayer !== 'enclosure') {
    syncOpenToggle(true, false);
  }
}

// Teknologi 5-Step Sub-Stepper
function setTechStep(stepId, applyCamera = true) {
  if (!TECH_STEPS[stepId]) return;
  currentTechStep = stepId;
  const idx = TECH_ORDER.indexOf(stepId);
  techStepCount.textContent = `${idx + 1} / ${TECH_ORDER.length}`;

  techTabs.forEach((tab) => {
    const active = tab.dataset.tech === stepId;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  techPanes.forEach((pane) => {
    pane.hidden = pane.dataset.techPane !== stepId;
  });

  if (applyCamera && !selectedComponentId && !tourActive) {
    const kf = TECH_STEPS[stepId];
    viewer.applyChapterKeyframe(kf);
    syncOpenToggle(kf.openMode, false);
    activeLayer = kf.subsystem || 'all';
    subsystemSelect.value = activeLayer;
    mobileSubsystemSelect.value = activeLayer;
  }
}

// Guided Auto Tour
function buildTourDots() {
  tourDots.innerHTML = '';
  TOUR_STOPS.forEach((_, i) => {
    const dot = document.createElement('span');
    dot.className = 'tour-dot' + (i === tourIndex ? ' is-active' : '');
    tourDots.appendChild(dot);
  });
}

function goTourStop(index, scheduleAuto = true) {
  clearTimeout(tourTimer);
  tourIndex = (index + TOUR_STOPS.length) % TOUR_STOPS.length;
  const stop = TOUR_STOPS[tourIndex];

  if (selectedComponentId) closeDetailPanel(false);
  syncOpenToggle(stop.openMode, false);
  activeLayer = stop.subsystem;
  subsystemSelect.value = activeLayer;
  mobileSubsystemSelect.value = activeLayer;
  viewer.setSubsystemLayer(stop.subsystem);
  viewer.setLoraSignalVisible(Boolean(stop.showLoraSignal));
  viewer.setAutoRotateAllowed(false);
  viewer.flyTo(stop.cameraPos, stop.cameraTarget, 0.9);

  tourStepBadge.textContent = `${tourIndex + 1} / ${TOUR_STOPS.length}`;
  tourTitle.textContent = stop.title;
  tourDesc.textContent = stop.description;
  buildTourDots();
  tourCard.hidden = false;
  syncPanelLayout();

  if (scheduleAuto && tourActive) {
    tourTimer = window.setTimeout(() => {
      if (!tourActive) return;
      if (tourIndex < TOUR_STOPS.length - 1) {
        goTourStop(tourIndex + 1, true);
      } else {
        stopTour(true);
      }
    }, 6500);
  }
}

function startTour() {
  viewer.cancelIntroDolly();
  tourActive = true;
  btnTour.setAttribute('aria-pressed', 'true');
  labelTour.textContent = 'Hentikan Tur';
  goTourStop(0, true);
}

function stopTour(restoreCamera = true) {
  tourActive = false;
  clearTimeout(tourTimer);
  tourCard.hidden = true;
  btnTour.setAttribute('aria-pressed', 'false');
  labelTour.textContent = 'Tur Otomatis';
  activeLayer = 'all';
  subsystemSelect.value = 'all';
  mobileSubsystemSelect.value = 'all';
  viewer.setSubsystemLayer('all');
  viewer.setLoraSignalVisible(currentChapter === 'teknologi' && currentTechStep === 'lora');
  viewer.setAutoRotateAllowed(!autoRotatePaused);
  if (restoreCamera) {
    const kf = currentChapter === 'teknologi' ? TECH_STEPS[currentTechStep] : STORY_CHAPTERS[currentChapter];
    if (kf) viewer.applyChapterKeyframe(kf);
  }
  syncPanelLayout();
}

// FSM Power Mode Simulator
function setFsmMode(modeId) {
  const mode = FSM_MODES[modeId];
  if (!mode) return;
  viewer.setFsmMode(modeId);

  const readout = document.getElementById('fsm-readout');
  readout.dataset.state = modeId;
  document.getElementById('fsm-name').textContent = `${mode.name} (${mode.range})`;
  document.getElementById('fsm-ift').textContent = `I_FT ${mode.sampleIft} / 100`;
  document.getElementById('fsm-meter-fill').style.width = `${mode.sampleIft}%`;
  document.getElementById('fsm-summary').textContent = mode.summary;
  document.getElementById('fsm-current').textContent = `Estimasi konsumsi: ${mode.currentDraw}`;

  fsmButtons.forEach((btn) => {
    const active = btn.dataset.fsm === modeId;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

// Initialize Three.js Viewer inside dedicated Grid Stage Cell
const viewer = new ArboraViewer(canvas, stageWrap, {
  onProgress(pct) {
    loadProgress.value = pct;
    loaderPct.textContent = `${pct}%`;
  },
  onLoaded({ count }) {
    loadProgress.value = 100;
    loaderPct.textContent = '100%';
    loaderStatus.textContent = `Siap (${count} komponen)`;
    viewer.resizeToContainer();
    syncPanorama(panoramaOn, false);
    window.setTimeout(() => {
      loaderOverlay.classList.add('is-hidden');
      if (panoramaOn) {
        viewer.playIntroDolly();
      } else {
        viewer.autoFrameHardware(false, 0.05);
      }
    }, 220);
  },
  onHover(id, x, y) {
    if (selectedComponentId && id === selectedComponentId) {
      hoverTooltip.hidden = true;
      return;
    }
    showTooltip(id, x, y);
  },
  onHoverMove(id, x, y) {
    if (!hoverTooltip.hidden && id) {
      positionTooltip(x, y);
    }
  },
  onSelect(id) {
    openDetailPanel(id);
  },
});

// Wire Up Controls
btnToggleOpen.addEventListener('click', () => {
  viewer.cancelIntroDolly();
  syncOpenToggle(!isExploded, true);
});
btnHeroOpen.addEventListener('click', () => {
  viewer.cancelIntroDolly();
  syncOpenToggle(!isExploded, true);
});

btnPanorama.addEventListener('click', () => {
  syncPanorama(!panoramaOn, true);
});

btnTour.addEventListener('click', () => (tourActive ? stopTour(true) : startTour()));
btnFinalTour.addEventListener('click', () => startTour());
btnTourStop.addEventListener('click', () => stopTour(true));
btnTourPrev.addEventListener('click', () => goTourStop(tourIndex - 1, false));
btnTourNext.addEventListener('click', () => goTourStop(tourIndex + 1, false));

subsystemSelect.addEventListener('change', () => setLayer(subsystemSelect.value));
mobileSubsystemSelect.addEventListener('change', () => {
  setLayer(mobileSubsystemSelect.value);
  closeMobileMenu();
});

btnDetailClose.addEventListener('click', () => closeDetailPanel(true));
btnDetailPrev.addEventListener('click', () => stepDetail(-1));
btnDetailNext.addEventListener('click', () => stepDetail(1));

// Mobile swipe-down on bottom sheet handle closes panel naturally
for (const panel of [detailPanel, tourCard]) {
  const handle = panel.querySelector('.sheet-handle');
  if (!handle) continue;
  let startY = 0;
  handle.addEventListener('touchstart', (e) => {
    startY = e.touches[0].clientY;
  }, { passive: true });
  handle.addEventListener('touchend', (e) => {
    const dy = e.changedTouches[0].clientY - startY;
    if (dy > 36) {
      if (panel === detailPanel) closeDetailPanel(true);
      else stopTour(true);
    }
  }, { passive: true });
}

// Hamburger menu events
btnHamburger.addEventListener('click', () => {
  if (mobileMenu.hidden) openMobileMenu();
  else closeMobileMenu();
});
btnCloseMobileMenu.addEventListener('click', closeMobileMenu);
mobileMenuBackdrop.addEventListener('click', closeMobileMenu);

// WCAG 2.2.2 Pause/Play Auto-Rotate
function syncAutoRotateButton() {
  const txt = autoRotatePaused ? 'Lanjut Putar' : 'Jeda Putar';
  labelAutoRotate.textContent = txt;
  btnMobileRotate.textContent = autoRotatePaused ? 'Lanjut Putar Otomatis' : 'Jeda Putar Otomatis';
  viewer.setAutoRotatePaused(autoRotatePaused);
}
syncAutoRotateButton();
btnAutoRotate.addEventListener('click', () => {
  autoRotatePaused = !autoRotatePaused;
  syncAutoRotateButton();
});
btnMobileRotate.addEventListener('click', () => {
  autoRotatePaused = !autoRotatePaused;
  syncAutoRotateButton();
  closeMobileMenu();
});

btnResetCam.addEventListener('click', () => {
  viewer.cancelIntroDolly();
  if (tourActive) stopTour(false);
  if (selectedComponentId) closeDetailPanel(false);
  activeLayer = 'all';
  subsystemSelect.value = 'all';
  mobileSubsystemSelect.value = 'all';
  viewer.setSubsystemLayer('all');
  syncOpenToggle(false, false);
  viewer.setLoraSignalVisible(false);
  viewer.autoFrameHardware(false, 0.78);
  syncPanelLayout();
});

// Teknologi Sub-Stepper
techTabs.forEach((tab) => {
  tab.addEventListener('click', () => setTechStep(tab.dataset.tech, true));
});
btnTechPrev.addEventListener('click', () => {
  const idx = TECH_ORDER.indexOf(currentTechStep);
  setTechStep(TECH_ORDER[(idx - 1 + TECH_ORDER.length) % TECH_ORDER.length], true);
});
btnTechNext.addEventListener('click', () => {
  const idx = TECH_ORDER.indexOf(currentTechStep);
  setTechStep(TECH_ORDER[(idx + 1) % TECH_ORDER.length], true);
});

document.querySelectorAll('[data-focus]').forEach((el) => {
  el.addEventListener('click', () => {
    const parentSec = el.closest('.story-section');
    if (parentSec?.dataset.chapter) {
      currentChapter = parentSec.dataset.chapter;
      setActiveNavLink(currentChapter);
    }
    viewer.focusComponent(el.dataset.focus, true);
  });
});

fsmButtons.forEach((btn) => {
  btn.addEventListener('click', () => setFsmMode(btn.dataset.fsm));
});

// Keyboard Escape closes mobile menu, Detail Panel, or Tour (works silently without cluttering UI labels)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!mobileMenu.hidden) {
      closeMobileMenu();
    } else if (selectedComponentId) {
      closeDetailPanel(true);
    } else if (tourActive) {
      stopTour(true);
    }
  }
});

// Scrolling the story pane skips opening establishing dolly immediately
storyPane.addEventListener('scroll', () => {
  viewer.cancelIntroDolly();
}, { passive: true });

// Scrollytelling Section Observer rooted directly to .story-pane!
const storySections = Array.from(document.querySelectorAll('.story-section'));
const storyObserver = new IntersectionObserver(
  (entries) => {
    if (selectedComponentId || tourActive) return;
    for (const entry of entries) {
      if (entry.isIntersecting) {
        const chapter = entry.target.dataset.chapter;
        if (!chapter || chapter === currentChapter) continue;
        currentChapter = chapter;
        setActiveNavLink(chapter);
        const kf = chapter === 'teknologi' ? TECH_STEPS[currentTechStep] : STORY_CHAPTERS[chapter];
        if (kf) {
          viewer.applyChapterKeyframe(kf);
          syncOpenToggle(kf.openMode, false);
          activeLayer = kf.subsystem || 'all';
          subsystemSelect.value = activeLayer;
          mobileSubsystemSelect.value = activeLayer;
        }
      }
    }
  },
  { root: storyPane, rootMargin: '-38% 0px -38% 0px', threshold: 0 }
);
storySections.forEach((sec) => storyObserver.observe(sec));

// Clicking any nav link closes Detail/Tour/Mobile menu and scrolls smoothly inside .story-pane
allNavLinks.forEach((link) => {
  link.addEventListener('click', (e) => {
    e.preventDefault();
    const chapter = link.dataset.nav;
    const targetSec = document.getElementById(chapter);
    viewer.cancelIntroDolly();
    closeMobileMenu();
    if (selectedComponentId) closeDetailPanel(false);
    if (tourActive) stopTour(false);
    if (targetSec) {
      currentChapter = chapter;
      setActiveNavLink(chapter);
      const kf = chapter === 'teknologi' ? TECH_STEPS[currentTechStep] : STORY_CHAPTERS[chapter];
      if (kf) {
        viewer.applyChapterKeyframe(kf);
        syncOpenToggle(kf.openMode, false);
        activeLayer = kf.subsystem || 'all';
        subsystemSelect.value = activeLayer;
        mobileSubsystemSelect.value = activeLayer;
      }
      requestAnimationFrame(() => {
        targetSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  });
});

// Initialize Defaults & Load Draco GLB
syncPanorama(panoramaOn, false);
setTechStep('trimodal', false);
setFsmMode('eco');
viewer.loadModel('/models/arbora-guard.glb').catch((err) => {
  loaderStatus.textContent = `Gagal memuat model 3D: ${err.message}`;
  console.error(err);
});

window.__ARBORA_VIEWER = viewer;
