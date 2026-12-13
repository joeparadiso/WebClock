/********************************************************************************
 * snapLayout.js -- WebClock Dashboard Snap-To, Buffer & Smart Reflow Engine
 * DETAILS:
 *  - Provides a unified 20px invisible buffer zone around all dashboard cards
 *    (.clock, #todo-container, .stopwatch-card, .timer-card).
 *  - Magnetic edge, center, and 20px buffer gap snapping while dragging with
 *    subtle glowing alignment guides and buffer zone highlights.
 *  - Hard buffer + Push/Swap physics:
 *      * Main Clock (.clock) is an immovable anchor when other cards interact
 *        with it: widgets cannot push or swap the Main Clock and instead scoot
 *        smoothly along its 20px buffer perimeter.
 *      * Movable widgets snap/stop at the 20px buffer on light contact, and
 *        swap or push neighbor widgets out of the way when pushed past the
 *        buffer threshold.
 *  - Smart non-overlapping slot placement when opening/creating widgets.
 *  - Automatic vertical column reflow (pushing stacked cards down when a card
 *    expands/grows, and compacting stacked cards upward when a card collapses
 *    or closes).
 *  - "Tidy Layout" action to cleanly re-balance and snap all visible cards.
 ********************************************************************************/

(function () {
  "use strict";

  const BUFFER_GAP = 20;
  const VIEWPORT_MARGIN = 16;
  const MIN_TOP = 54;
  const SNAP_THRESHOLD = 14;
  const PUSH_PENETRATION_THRESHOLD = 28;
  const SWAP_COOLDOWN_MS = 260;

  let guideOverlay = null;
  let lastSwapTime = 0;

  /********************************************************************************
   * Overlay DOM Management for Visual Snap Guides & Buffer Highlights
   ********************************************************************************/
  function ensureGuideOverlay() {
    if (guideOverlay && document.body.contains(guideOverlay)) {
      return guideOverlay;
    }
    guideOverlay = document.getElementById("snap-guides-overlay");
    if (!guideOverlay) {
      guideOverlay = document.createElement("div");
      guideOverlay.id = "snap-guides-overlay";
      guideOverlay.className = "snap-guides-overlay";
      guideOverlay.setAttribute("aria-hidden", "true");
      document.body.appendChild(guideOverlay);
    }
    return guideOverlay;
  }

  function clearSnapGuides() {
    if (!guideOverlay) return;
    guideOverlay.innerHTML = "";
  }

  function renderSnapGuides(guides, bufferHighlights) {
    const overlay = ensureGuideOverlay();
    let html = "";

    if (Array.isArray(bufferHighlights)) {
      bufferHighlights.forEach(zone => {
        if (zone.width > 0 && zone.height > 0) {
          html += `<div class="snap-buffer-pill" style="left:${Math.round(zone.left)}px;top:${Math.round(zone.top)}px;width:${Math.round(zone.width)}px;height:${Math.round(zone.height)}px;"></div>`;
        }
      });
    }

    if (Array.isArray(guides)) {
      guides.forEach(g => {
        if (g.type === "vertical") {
          const top = Math.round(Math.min(g.y1, g.y2));
          const height = Math.round(Math.max(12, Math.abs(g.y2 - g.y1)));
          html += `<div class="snap-guide-line vertical" style="left:${Math.round(g.x)}px;top:${top}px;height:${height}px;"></div>`;
        } else if (g.type === "horizontal") {
          const left = Math.round(Math.min(g.x1, g.x2));
          const width = Math.round(Math.max(12, Math.abs(g.x2 - g.x1)));
          html += `<div class="snap-guide-line horizontal" style="left:${left}px;top:${Math.round(g.y)}px;width:${width}px;"></div>`;
        }
      });
    }

    overlay.innerHTML = html;
  }

  /********************************************************************************
   * Card Discovery & Geometry Helpers
   ********************************************************************************/
  function isElementVisible(el) {
    if (!el || !document.body.contains(el)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function getCardDescriptor(el) {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const computedPos = window.getComputedStyle(el).position;
    const isFixed = el.style.position === "fixed" || computedPos === "fixed";
    const styleLeft = parseFloat(el.style.left);
    const styleTop = parseFloat(el.style.top);
    const left = !isNaN(styleLeft) && isFixed ? styleLeft : rect.left;
    const top = !isNaN(styleTop) && isFixed ? styleTop : rect.top;
    const width = rect.width || el.offsetWidth || 450;
    const height = rect.height || el.offsetHeight || 140;

    let type = "widget";
    let id = el.getAttribute("data-id") || el.id || "";
    let isAnchor = false;

    if (el.classList.contains("clock")) {
      type = "clock";
      id = "main-clock";
      isAnchor = true;
    } else if (el.id === "todo-container") {
      type = "todo";
      id = "todo-container";
    } else if (el.classList.contains("stopwatch-card")) {
      type = "stopwatch";
    } else if (el.classList.contains("timer-card")) {
      type = "alarm";
    }

    return {
      el,
      type,
      id,
      isAnchor,
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      centerX: left + width / 2,
      centerY: top + height / 2
    };
  }

  function getVisibleCards(excludeEl = null) {
    const cards = [];

    const clockEl = document.querySelector(".clock");
    if (clockEl && clockEl !== excludeEl && isElementVisible(clockEl)) {
      cards.push(getCardDescriptor(clockEl));
    }

    const todoEl = document.getElementById("todo-container");
    if (todoEl && todoEl !== excludeEl && isElementVisible(todoEl)) {
      cards.push(getCardDescriptor(todoEl));
    }

    document.querySelectorAll(".stopwatch-card").forEach(swEl => {
      if (swEl !== excludeEl && isElementVisible(swEl)) {
        cards.push(getCardDescriptor(swEl));
      }
    });

    document.querySelectorAll(".timer-card").forEach(timerEl => {
      if (timerEl !== excludeEl && isElementVisible(timerEl)) {
        cards.push(getCardDescriptor(timerEl));
      }
    });

    return cards;
  }

  function clampToViewport(left, top, width, height) {
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(MIN_TOP, window.innerHeight - height - VIEWPORT_MARGIN);
    return {
      left: Math.round(Math.max(VIEWPORT_MARGIN, Math.min(left, maxLeft))),
      top: Math.round(Math.max(MIN_TOP, Math.min(top, maxTop)))
    };
  }

  function animateCardTo(el, left, top) {
    if (!el) return;
    el.classList.add("is-layout-animating");
    el.style.position = "fixed";
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.margin = "0";

    if (el._layoutAnimTimer) {
      clearTimeout(el._layoutAnimTimer);
    }
    el._layoutAnimTimer = setTimeout(() => {
      el.classList.remove("is-layout-animating");
      el._layoutAnimTimer = null;
    }, 300);
  }

  function persistCardPosition(cardDesc, left, top, animate = true) {
    if (!cardDesc || !cardDesc.el) return;
    const clamped = clampToViewport(left, top, cardDesc.width, cardDesc.height);
    cardDesc.left = clamped.left;
    cardDesc.top = clamped.top;
    cardDesc.right = clamped.left + cardDesc.width;
    cardDesc.bottom = clamped.top + cardDesc.height;
    cardDesc.centerX = clamped.left + cardDesc.width / 2;
    cardDesc.centerY = clamped.top + cardDesc.height / 2;

    if (animate) {
      animateCardTo(cardDesc.el, clamped.left, clamped.top);
    } else {
      cardDesc.el.style.position = "fixed";
      cardDesc.el.style.left = `${clamped.left}px`;
      cardDesc.el.style.top = `${clamped.top}px`;
      cardDesc.el.style.margin = "0";
    }

    if (cardDesc.type === "todo" && window.WebClockTodo && typeof window.WebClockTodo.setPositionFromLayout === "function") {
      window.WebClockTodo.setPositionFromLayout(clamped.left, clamped.top);
    } else if (cardDesc.type === "stopwatch" && window.WebClockStopwatch && typeof window.WebClockStopwatch.setCardPositionFromLayout === "function") {
      window.WebClockStopwatch.setCardPositionFromLayout(cardDesc.id, clamped.left, clamped.top);
    } else if (cardDesc.type === "alarm" && window.WebClockAlarms && typeof window.WebClockAlarms.setAlarmPositionFromLayout === "function") {
      window.WebClockAlarms.setAlarmPositionFromLayout(cardDesc.id, clamped.left, clamped.top);
    }
  }

  /********************************************************************************
   * Rectangle Overlap & Buffer Math
   ********************************************************************************/
  function getBufferedOverlap(a, b, gap = BUFFER_GAP) {
    // Exact symmetric check: expand b by gap on all sides
    const bExpLeft = b.left - gap;
    const bExpRight = b.left + b.width + gap;
    const bExpTop = b.top - gap;
    const bExpBottom = b.top + b.height + gap;

    const penLeft = (a.left + a.width) - bExpLeft;   // how far a's right edge is past b's left buffer
    const penRight = bExpRight - a.left;             // how far a's left edge is past b's right buffer
    const penTop = (a.top + a.height) - bExpTop;     // how far a's bottom edge is past b's top buffer
    const penBottom = bExpBottom - a.top;            // how far a's top edge is past b's bottom buffer

    if (penLeft <= 0 || penRight <= 0 || penTop <= 0 || penBottom <= 0) {
      return null;
    }

    const minX = Math.min(penLeft, penRight);
    const minY = Math.min(penTop, penBottom);

    return {
      penLeft,
      penRight,
      penTop,
      penBottom,
      minX,
      minY,
      penetration: Math.min(minX, minY)
    };
  }

  function hasAnyBufferedOverlap(box, obstacles, gap = BUFFER_GAP - 1) {
    if (!Array.isArray(obstacles)) return false;
    for (let i = 0; i < obstacles.length; i++) {
      if (obstacles[i] && getBufferedOverlap(box, obstacles[i], gap)) {
        return true;
      }
    }
    return false;
  }

  function buildBufferHighlightBetween(a, b) {
    const horizOverlapLeft = Math.max(a.left, b.left);
    const horizOverlapRight = Math.min(a.left + a.width, b.left + b.width);
    const vertOverlapTop = Math.max(a.top, b.top);
    const vertOverlapBottom = Math.min(a.top + a.height, b.top + b.height);

    // Side-by-side buffer highlight
    if (vertOverlapBottom - vertOverlapTop > 20) {
      const gapRightToLeft = b.left - (a.left + a.width);
      if (Math.abs(gapRightToLeft - BUFFER_GAP) <= 2) {
        return {
          left: a.left + a.width,
          top: vertOverlapTop,
          width: BUFFER_GAP,
          height: vertOverlapBottom - vertOverlapTop
        };
      }
      const gapLeftToRight = a.left - (b.left + b.width);
      if (Math.abs(gapLeftToRight - BUFFER_GAP) <= 2) {
        return {
          left: b.left + b.width,
          top: vertOverlapTop,
          width: BUFFER_GAP,
          height: vertOverlapBottom - vertOverlapTop
        };
      }
    }

    // Stacked vertical buffer highlight
    if (horizOverlapRight - horizOverlapLeft > 20) {
      const gapBottomToTop = b.top - (a.top + a.height);
      if (Math.abs(gapBottomToTop - BUFFER_GAP) <= 2) {
        return {
          left: horizOverlapLeft,
          top: a.top + a.height,
          width: horizOverlapRight - horizOverlapLeft,
          height: BUFFER_GAP
        };
      }
      const gapTopToBottom = a.top - (b.top + b.height);
      if (Math.abs(gapTopToBottom - BUFFER_GAP) <= 2) {
        return {
          left: horizOverlapLeft,
          top: b.top + b.height,
          width: horizOverlapRight - horizOverlapLeft,
          height: BUFFER_GAP
        };
      }
    }

    return null;
  }

  /********************************************************************************
   * Magnetic Edge, Center, and 20px Buffer Gap Snapping
   ********************************************************************************/
  function computeMagneticSnap(rawLeft, rawTop, width, height, otherCards) {
    let bestSnapX = { dist: SNAP_THRESHOLD + 1, left: rawLeft, guide: null };
    let bestSnapY = { dist: SNAP_THRESHOLD + 1, top: rawTop, guide: null };

    const right = rawLeft + width;
    const bottom = rawTop + height;
    const centerX = rawLeft + width / 2;
    const centerY = rawTop + height / 2;

    // 1. Viewport horizontal center snap
    const vpCenterX = window.innerWidth / 2;
    const distVpCenter = Math.abs(centerX - vpCenterX);
    if (distVpCenter <= SNAP_THRESHOLD && distVpCenter < bestSnapX.dist) {
      bestSnapX = {
        dist: distVpCenter,
        left: vpCenterX - width / 2,
        guide: {
          type: "vertical",
          x: vpCenterX,
          y1: MIN_TOP,
          y2: window.innerHeight - VIEWPORT_MARGIN
        }
      };
    }

    // 2. Compare against every visible card
    otherCards.forEach(other => {
      const spanY1 = Math.min(rawTop, other.top) - 8;
      const spanY2 = Math.max(bottom, other.bottom) + 8;
      const spanX1 = Math.min(rawLeft, other.left) - 8;
      const spanX2 = Math.max(right, other.right) + 8;

      // X-axis candidates:
      const xCandidates = [
        // Buffer gap to left of other card (dragged.right = other.left - BUFFER_GAP)
        {
          targetLeft: other.left - width - BUFFER_GAP,
          guideX: other.left - BUFFER_GAP / 2,
          isBufferSnap: true
        },
        // Buffer gap to right of other card (dragged.left = other.right + BUFFER_GAP)
        {
          targetLeft: other.right + BUFFER_GAP,
          guideX: other.right + BUFFER_GAP / 2,
          isBufferSnap: true
        },
        // Left-to-Left edge alignment
        {
          targetLeft: other.left,
          guideX: other.left
        },
        // Right-to-Right edge alignment
        {
          targetLeft: other.right - width,
          guideX: other.right
        },
        // CenterX-to-CenterX alignment
        {
          targetLeft: other.centerX - width / 2,
          guideX: other.centerX
        }
      ];

      xCandidates.forEach(cand => {
        const d = Math.abs(rawLeft - cand.targetLeft);
        if (d <= SNAP_THRESHOLD && d < bestSnapX.dist) {
          bestSnapX = {
            dist: d,
            left: cand.targetLeft,
            guide: {
              type: "vertical",
              x: cand.guideX,
              y1: spanY1,
              y2: spanY2
            }
          };
        }
      });

      // Y-axis candidates:
      const yCandidates = [
        // Buffer gap above other card (dragged.bottom = other.top - BUFFER_GAP)
        {
          targetTop: other.top - height - BUFFER_GAP,
          guideY: other.top - BUFFER_GAP / 2,
          isBufferSnap: true
        },
        // Buffer gap below other card (dragged.top = other.bottom + BUFFER_GAP)
        {
          targetTop: other.bottom + BUFFER_GAP,
          guideY: other.bottom + BUFFER_GAP / 2,
          isBufferSnap: true
        },
        // Top-to-Top edge alignment
        {
          targetTop: other.top,
          guideY: other.top
        },
        // Bottom-to-Bottom edge alignment
        {
          targetTop: other.bottom - height,
          guideY: other.bottom
        },
        // CenterY-to-CenterY alignment
        {
          targetTop: other.centerY - height / 2,
          guideY: other.centerY
        }
      ];

      yCandidates.forEach(cand => {
        const d = Math.abs(rawTop - cand.targetTop);
        if (d <= SNAP_THRESHOLD && d < bestSnapY.dist) {
          bestSnapY = {
            dist: d,
            top: cand.targetTop,
            guide: {
              type: "horizontal",
              y: cand.guideY,
              x1: spanX1,
              x2: spanX2
            }
          };
        }
      });
    });

    const activeGuides = [];
    if (bestSnapX.guide) activeGuides.push(bestSnapX.guide);
    if (bestSnapY.guide) activeGuides.push(bestSnapY.guide);

    return {
      left: bestSnapX.left,
      top: bestSnapY.top,
      guides: activeGuides
    };
  }

  /********************************************************************************
   * Obstacle Hard Buffer Clamp
   * Smoothly slides a card to the nearest valid position outside an obstacle's
   * 20px buffer perimeter without diagonal flinging or pushing off-screen.
   ********************************************************************************/
  function clampOutsideObstacle(proposed, obstacle, gap = BUFFER_GAP, extraObstacles = []) {
    const { left, top, width, height } = proposed;
    const baseClamped = clampToViewport(left, top, width, height);
    const baseBox = { left: baseClamped.left, top: baseClamped.top, width, height };

    if (!obstacle || !getBufferedOverlap(baseBox, obstacle, gap)) {
      return baseClamped;
    }

    const leftX = obstacle.left - width - gap;
    const rightX = obstacle.right + gap;
    const aboveY = obstacle.top - height - gap;
    const belowY = obstacle.bottom + gap;

    // 1. Evaluate all 4 single-axis escapes (always keeping the perpendicular axis at proposed)
    const singleAxisCandidates = [
      clampToViewport(leftX, baseClamped.top, width, height),
      clampToViewport(rightX, baseClamped.top, width, height),
      clampToViewport(baseClamped.left, aboveY, width, height),
      clampToViewport(baseClamped.left, belowY, width, height)
    ];

    function pickBestValid(candidates) {
      let bestClean = null;
      let bestCleanDist = Infinity;
      let bestClearPrimary = null;
      let bestClearPrimaryDist = Infinity;

      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        const box = { left: c.left, top: c.top, width, height };
        if (getBufferedOverlap(box, obstacle, gap - 1)) continue;

        const dist = Math.hypot(c.left - baseClamped.left, c.top - baseClamped.top);
        const hitsExtra = extraObstacles.length > 0 && hasAnyBufferedOverlap(box, extraObstacles, gap - 1);

        if (!hitsExtra && dist < bestCleanDist) {
          bestCleanDist = dist;
          bestClean = c;
        }
        if (dist < bestClearPrimaryDist) {
          bestClearPrimaryDist = dist;
          bestClearPrimary = c;
        }
      }

      return bestClean || bestClearPrimary;
    }

    const singleAxisBest = pickBestValid(singleAxisCandidates);
    if (singleAxisBest) {
      return singleAxisBest;
    }

    // 2. Fallback: evaluate the 4 corner escapes around the obstacle (e.g., obstacle near a corner)
    const cornerCandidates = [
      clampToViewport(leftX, aboveY, width, height),
      clampToViewport(rightX, aboveY, width, height),
      clampToViewport(leftX, belowY, width, height),
      clampToViewport(rightX, belowY, width, height)
    ];

    const cornerBest = pickBestValid(cornerCandidates);
    if (cornerBest) {
      return cornerBest;
    }

    // 3. Last resort (viewport too small to separate): pick candidate with smallest overlap penetration
    const allCandidates = singleAxisCandidates.concat(cornerCandidates);
    let leastOverlapCandidate = baseClamped;
    let leastOverlapScore = Infinity;
    for (let i = 0; i < allCandidates.length; i++) {
      const c = allCandidates[i];
      const ov = getBufferedOverlap({ left: c.left, top: c.top, width, height }, obstacle, gap);
      const score = ov ? ov.penetration : 0;
      if (score < leastOverlapScore) {
        leastOverlapScore = score;
        leastOverlapCandidate = c;
      }
    }

    return leastOverlapCandidate;
  }

  /********************************************************************************
   * Helper: Can a movable card fit at (targetLeft, targetTop) without hitting
   * viewport bounds, the Main Clock, or any specified obstacle cards?
   ********************************************************************************/
  function isValidWidgetPlacement(targetLeft, targetTop, width, height, anchorClock, otherObstacles = null) {
    if (
      targetLeft < VIEWPORT_MARGIN - 2 ||
      targetLeft + width > window.innerWidth - VIEWPORT_MARGIN + 2 ||
      targetTop < MIN_TOP - 2 ||
      targetTop + height > window.innerHeight - VIEWPORT_MARGIN + 2
    ) {
      return false;
    }
    const box = { left: targetLeft, top: targetTop, width, height };
    if (anchorClock && getBufferedOverlap(box, anchorClock, BUFFER_GAP - 1)) {
      return false;
    }
    if (otherObstacles && hasAnyBufferedOverlap(box, otherObstacles, BUFFER_GAP - 1)) {
      return false;
    }
    return true;
  }

  /********************************************************************************
   * Atomic Push-Chain Solver
   * Simulates pushing a neighbor card (and cascading into any cards it bumps).
   * Only commits if every affected card lands in a valid, non-overlapping spot.
   ********************************************************************************/
  function tryAtomicPushChain(initialCard, targetLeft, targetTop, draggedBox, allMovables, anchorClock) {
    const plannedPositions = new Map();
    const queue = [{ card: initialCard, left: targetLeft, top: targetTop }];

    while (queue.length > 0) {
      const { card, left, top } = queue.shift();
      const roundedLeft = Math.round(left);
      const roundedTop = Math.round(top);

      // Must fit inside viewport and not overlap Main Clock
      if (!isValidWidgetPlacement(roundedLeft, roundedTop, card.width, card.height, anchorClock)) {
        return null;
      }

      const nextBox = {
        left: roundedLeft,
        top: roundedTop,
        width: card.width,
        height: card.height,
        right: roundedLeft + card.width,
        bottom: roundedTop + card.height,
        centerX: roundedLeft + card.width / 2,
        centerY: roundedTop + card.height / 2
      };

      // Must not overlap the dragged card itself
      if (draggedBox && getBufferedOverlap(nextBox, draggedBox, BUFFER_GAP - 1)) {
        return null;
      }

      // Must not overlap any already-planned card in this push chain
      for (const [plannedEl, plannedPos] of plannedPositions.entries()) {
        if (plannedEl === card.el) continue;
        if (getBufferedOverlap(nextBox, plannedPos.box, BUFFER_GAP - 1)) {
          return null;
        }
      }

      plannedPositions.set(card.el, { card, left: roundedLeft, top: roundedTop, box: nextBox });

      // Check if this moved card bumps any unvisited movable card
      for (let i = 0; i < allMovables.length; i++) {
        const other = allMovables[i];
        if (plannedPositions.has(other.el)) continue;

        const ov = getBufferedOverlap(nextBox, other, BUFFER_GAP);
        if (!ov) continue;

        let pushLeft = other.left;
        let pushTop = other.top;
        if (ov.minY <= ov.minX) {
          if (nextBox.centerY <= other.centerY) {
            pushTop = nextBox.bottom + BUFFER_GAP;
          } else {
            pushTop = nextBox.top - other.height - BUFFER_GAP;
          }
        } else {
          if (nextBox.centerX <= other.centerX) {
            pushLeft = nextBox.right + BUFFER_GAP;
          } else {
            pushLeft = nextBox.left - other.width - BUFFER_GAP;
          }
        }

        queue.push({ card: other, left: pushLeft, top: pushTop });
      }
    }

    return plannedPositions;
  }

  function commitPlannedPositions(plannedPositions, animate = true) {
    if (!plannedPositions) return;
    plannedPositions.forEach(({ card, left, top }) => {
      persistCardPosition(card, left, top, animate);
    });
  }

  /********************************************************************************
   * Drag Resolution Pipeline for Dashboard Widgets & Main Clock
   ********************************************************************************/
  function resolveDragPosition(draggedEl, rawLeft, rawTop, dragContext = {}) {
    if (!draggedEl) return { left: rawLeft, top: rawTop };

    const draggedRect = draggedEl.getBoundingClientRect();
    const width = draggedRect.width || draggedEl.offsetWidth || 450;
    const height = draggedRect.height || draggedEl.offsetHeight || 140;
    const isClock = draggedEl.classList.contains("clock");

    if (!dragContext.slotOrigin) {
      dragContext.slotOrigin = { left: rawLeft, top: rawTop };
    }

    const otherCards = getVisibleCards(draggedEl);
    const anchorClock = isClock ? null : otherCards.find(c => c.isAnchor);
    const movableOthers = otherCards.filter(c => !c.isAnchor);

    // Step 1: Clamp raw coordinates to viewport
    const rawClamped = clampToViewport(rawLeft, rawTop, width, height);

    // Step 2: Compute magnetic edge/center/buffer snap
    const snapped = computeMagneticSnap(rawClamped.left, rawClamped.top, width, height, otherCards);
    let candidate = clampToViewport(snapped.left, snapped.top, width, height);

    // Prevent magnetic snap from pulling a widget into the Main Clock's buffer
    // when the raw cursor position is outside the Main Clock's buffer
    if (anchorClock && !getBufferedOverlap({ left: rawClamped.left, top: rawClamped.top, width, height }, anchorClock, BUFFER_GAP)) {
      if (getBufferedOverlap({ left: candidate.left, top: candidate.top, width, height }, anchorClock, BUFFER_GAP)) {
        // Try keeping only X snap or only Y snap; otherwise stay at rawClamped
        const tryOnlyX = clampToViewport(snapped.left, rawClamped.top, width, height);
        const tryOnlyY = clampToViewport(rawClamped.left, snapped.top, width, height);
        if (!getBufferedOverlap({ left: tryOnlyX.left, top: tryOnlyX.top, width, height }, anchorClock, BUFFER_GAP)) {
          candidate = tryOnlyX;
        } else if (!getBufferedOverlap({ left: tryOnlyY.left, top: tryOnlyY.top, width, height }, anchorClock, BUFFER_GAP)) {
          candidate = tryOnlyY;
        } else {
          candidate = rawClamped;
        }
      }
    }

    // Helper: only show snap guides that still match the final resolved position
    function filterValidGuides(guides, finalCandidate) {
      if (!Array.isArray(guides)) return [];
      return guides.filter(g => {
        if (g.type === "vertical") return Math.abs(finalCandidate.left - snapped.left) <= 1.5;
        if (g.type === "horizontal") return Math.abs(finalCandidate.top - snapped.top) <= 1.5;
        return false;
      });
    }

    // If dragging the Main Clock itself:
    if (isClock) {
      const clockBox = {
        left: candidate.left,
        top: candidate.top,
        width,
        height,
        right: candidate.left + width,
        bottom: candidate.top + height,
        centerX: candidate.left + width / 2,
        centerY: candidate.top + height / 2
      };
      const bufferHighlights = [];

      // Main Clock pushes movable widgets out of its 20px buffer zone safely
      movableOthers.forEach(widget => {
        const ov = getBufferedOverlap(clockBox, widget, BUFFER_GAP);
        if (ov) {
          const siblingWidgets = movableOthers.filter(w => w.el !== widget.el);
          const escaped = clampOutsideObstacle(widget, clockBox, BUFFER_GAP, siblingWidgets);
          const plan = tryAtomicPushChain(widget, escaped.left, escaped.top, clockBox, movableOthers, null);
          if (plan) {
            commitPlannedPositions(plan, false);
          } else {
            persistCardPosition(widget, escaped.left, escaped.top, false);
          }
        }
        const hl = buildBufferHighlightBetween(clockBox, widget);
        if (hl) bufferHighlights.push(hl);
      });

      renderSnapGuides(filterValidGuides(snapped.guides, candidate), bufferHighlights);
      return candidate;
    }

    // Step 3: Enforce Immovable Main Clock 20px Buffer Barrier
    if (anchorClock) {
      candidate = clampOutsideObstacle(
        { left: candidate.left, top: candidate.top, width, height },
        anchorClock,
        BUFFER_GAP,
        movableOthers
      );
    }

    // Step 4: Resolve collisions against other movable widgets (Hard Buffer vs. Push/Swap)
    const now = Date.now();
    let hadNeighborOverlap = false;

    for (let i = 0; i < movableOthers.length; i++) {
      const neighbor = movableOthers[i];
      const proposedBox = { left: candidate.left, top: candidate.top, width, height };
      const rawBox = { left: rawClamped.left, top: rawClamped.top, width, height };

      const bufferedOv = getBufferedOverlap(proposedBox, neighbor, BUFFER_GAP);
      if (!bufferedOv) continue;

      hadNeighborOverlap = true;
      const otherObstacles = otherCards.filter(c => c.el !== neighbor.el);
      const rawOv = getBufferedOverlap(rawBox, neighbor, BUFFER_GAP);
      const rawPenetration = rawOv ? rawOv.penetration : bufferedOv.penetration;

      // Check horizontal overlap ratio to see if cards are in the same vertical column
      const horizOverlap = Math.min(proposedBox.left + width, neighbor.right) - Math.max(proposedBox.left, neighbor.left);
      const minCardWidth = Math.min(width, neighbor.width);
      const inSameColumn = horizOverlap > minCardWidth * 0.45;

      // If we recently swapped with this neighbor, keep the neighbor as a firm 20px barrier
      // until the user's cursor either clears the neighbor or reverses direction by >= 24px
      if (dragContext.swapLock && dragContext.swapLock.neighborId === neighbor.id) {
        const lock = dragContext.swapLock;
        const cleared = lock.direction === "down"
          ? rawClamped.top >= neighbor.bottom + BUFFER_GAP - 4
          : rawClamped.top + height <= neighbor.top - BUFFER_GAP + 4;
        const reversed = lock.direction === "down"
          ? rawClamped.top <= lock.triggerRawTop - 24
          : rawClamped.top >= lock.triggerRawTop + 24;

        if (cleared || reversed) {
          dragContext.swapLock = null;
        } else {
          const stopped = clampOutsideObstacle(proposedBox, neighbor, BUFFER_GAP, anchorClock ? [anchorClock] : []);
          candidate = { left: stopped.left, top: stopped.top };
          continue;
        }
      }

      // Zone 1: Hard Buffer Stop (light/normal contact < PUSH_PENETRATION_THRESHOLD)
      if (rawPenetration < PUSH_PENETRATION_THRESHOLD) {
        const clampedToNeighbor = clampOutsideObstacle(
          proposedBox,
          neighbor,
          BUFFER_GAP,
          anchorClock ? [anchorClock] : []
        );
        candidate = { left: clampedToNeighbor.left, top: clampedToNeighbor.top };
        continue;
      }

      // Zone 2: Intentional Push / Swap (deep penetration >= PUSH_PENETRATION_THRESHOLD)
      let handledBySwapOrPush = false;

      // 2A: Vertical Stack Swap — ONLY when dragging from an adjacent slot in the SAME column
      if (inSameColumn && now - lastSwapTime > SWAP_COOLDOWN_MS && dragContext.slotOrigin) {
        const originLeft = dragContext.slotOrigin.left;
        const originTop = dragContext.slotOrigin.top;
        const originHorizOverlap = Math.min(originLeft + width, neighbor.right) - Math.max(originLeft, neighbor.left);
        const originInSameColumn = originHorizOverlap > minCardWidth * 0.45;
        const originGapAbove = neighbor.top - (originTop + height);
        const originGapBelow = originTop - neighbor.bottom;
        const originAdjacent =
          (originGapAbove >= -12 && originGapAbove <= BUFFER_GAP * 3 + 20) ||
          (originGapBelow >= -12 && originGapBelow <= BUFFER_GAP * 3 + 20);

        const movingDown = rawClamped.top > originTop && neighbor.top > originTop - 10;
        const movingUp = rawClamped.top < originTop && neighbor.top < originTop + 10;

        if (originInSameColumn && originAdjacent && (movingDown || movingUp)) {
          let swapNeighborTop;
          let newOriginTop;

          if (movingDown) {
            swapNeighborTop = originTop;
            newOriginTop = originTop + neighbor.height + BUFFER_GAP;
          } else {
            swapNeighborTop = originTop + height - neighbor.height;
            newOriginTop = neighbor.top;
          }

          const swapNeighborLeft = neighbor.left;
          const remainingMovables = movableOthers.filter(c => c.el !== neighbor.el);

          if (
            isValidWidgetPlacement(swapNeighborLeft, swapNeighborTop, neighbor.width, neighbor.height, anchorClock, remainingMovables) &&
            isValidWidgetPlacement(candidate.left, newOriginTop, width, height, anchorClock)
          ) {
            persistCardPosition(neighbor, swapNeighborLeft, swapNeighborTop, true);
            dragContext.slotOrigin = { left: neighbor.left, top: newOriginTop };
            dragContext.swapLock = {
              neighborId: neighbor.id,
              direction: movingDown ? "down" : "up",
              triggerRawTop: rawClamped.top
            };
            lastSwapTime = now;

            // Clamp dragged card cleanly outside the swapped neighbor near the cursor
            const afterSwap = clampOutsideObstacle(
              { left: candidate.left, top: candidate.top, width, height },
              neighbor,
              BUFFER_GAP,
              anchorClock ? [anchorClock] : []
            );
            candidate = { left: afterSwap.left, top: afterSwap.top };
            handledBySwapOrPush = true;
          }
        }
      }

      // 2B: Atomic Directional Push if not swapped
      if (!handledBySwapOrPush) {
        const minPen = Math.min(bufferedOv.penLeft, bufferedOv.penRight, bufferedOv.penTop, bufferedOv.penBottom);
        let pushLeft = neighbor.left;
        let pushTop = neighbor.top;

        if (minPen === bufferedOv.penTop) {
          // Dragged card pushing neighbor downward
          pushTop = proposedBox.top + height + BUFFER_GAP;
        } else if (minPen === bufferedOv.penBottom) {
          // Dragged card pushing neighbor upward
          pushTop = proposedBox.top - neighbor.height - BUFFER_GAP;
        } else if (minPen === bufferedOv.penLeft) {
          // Dragged card pushing neighbor to the right
          pushLeft = proposedBox.left + width + BUFFER_GAP;
        } else {
          // Dragged card pushing neighbor to the left
          pushLeft = proposedBox.left - neighbor.width - BUFFER_GAP;
        }

        const pushPlan = tryAtomicPushChain(neighbor, pushLeft, pushTop, proposedBox, movableOthers, anchorClock);
        if (pushPlan) {
          commitPlannedPositions(pushPlan, true);
          dragContext.slotOrigin = { left: candidate.left, top: candidate.top };
          handledBySwapOrPush = true;
        } else {
          // If neighbor is blocked by viewport, Main Clock, or stacked widgets,
          // try swapping neighbor to the trailing side of the dragged card (only if collision-free)
          let oppositeLeft = neighbor.left;
          let oppositeTop = neighbor.top;
          if (minPen === bufferedOv.penTop) {
            oppositeTop = proposedBox.top - neighbor.height - BUFFER_GAP;
          } else if (minPen === bufferedOv.penBottom) {
            oppositeTop = proposedBox.top + height + BUFFER_GAP;
          } else if (minPen === bufferedOv.penLeft) {
            oppositeLeft = proposedBox.left - neighbor.width - BUFFER_GAP;
          } else {
            oppositeLeft = proposedBox.left + width + BUFFER_GAP;
          }

          if (
            now - lastSwapTime > SWAP_COOLDOWN_MS &&
            isValidWidgetPlacement(oppositeLeft, oppositeTop, neighbor.width, neighbor.height, anchorClock, otherObstacles)
          ) {
            persistCardPosition(neighbor, oppositeLeft, oppositeTop, true);
            dragContext.slotOrigin = { left: candidate.left, top: candidate.top };
            lastSwapTime = now;
            handledBySwapOrPush = true;
          } else {
            // Hard-stop against neighbor so cards never overlap
            const stopped = clampOutsideObstacle(
              proposedBox,
              neighbor,
              BUFFER_GAP,
              anchorClock ? [anchorClock] : []
            );
            candidate = { left: stopped.left, top: stopped.top };
          }
        }
      }
    }

    // Step 5: Multi-obstacle convergence pass to guarantee zero overlaps with Main Clock & neighbors
    for (let pass = 0; pass < 4; pass++) {
      let movedInPass = false;

      if (anchorClock) {
        const box = { left: candidate.left, top: candidate.top, width, height };
        if (getBufferedOverlap(box, anchorClock, BUFFER_GAP - 1)) {
          candidate = clampOutsideObstacle(box, anchorClock, BUFFER_GAP, movableOthers);
          movedInPass = true;
        }
      }

      for (let i = 0; i < movableOthers.length; i++) {
        const neighbor = movableOthers[i];
        const box = { left: candidate.left, top: candidate.top, width, height };
        if (getBufferedOverlap(box, neighbor, BUFFER_GAP - 1)) {
          const extras = anchorClock ? [anchorClock] : [];
          candidate = clampOutsideObstacle(box, neighbor, BUFFER_GAP, extras);
          movedInPass = true;
        }
      }

      if (!movedInPass) break;
    }

    // If dragged into an impossibly tight pocket where convergence still overlaps an obstacle,
    // hold at the last known clean drag position rather than jumping erratically or overlapping
    const postBox = { left: candidate.left, top: candidate.top, width, height };
    const stillOverlapping =
      (anchorClock && getBufferedOverlap(postBox, anchorClock, BUFFER_GAP - 1)) ||
      hasAnyBufferedOverlap(postBox, movableOthers, BUFFER_GAP - 1);

    if (stillOverlapping && dragContext.lastValidPos) {
      const lastBox = { left: dragContext.lastValidPos.left, top: dragContext.lastValidPos.top, width, height };
      const lastStillValid =
        (!anchorClock || !getBufferedOverlap(lastBox, anchorClock, BUFFER_GAP - 1)) &&
        !hasAnyBufferedOverlap(lastBox, movableOthers, BUFFER_GAP - 1);
      if (lastStillValid) {
        candidate = { left: dragContext.lastValidPos.left, top: dragContext.lastValidPos.top };
      }
    } else if (!stillOverlapping) {
      dragContext.lastValidPos = { left: candidate.left, top: candidate.top };
      // Keep slotOrigin fresh whenever the dragged card is moving cleanly in open space
      if (!hadNeighborOverlap) {
        dragContext.slotOrigin = { left: candidate.left, top: candidate.top };
      }
    }

    // Collect buffer highlights for any card resting at BUFFER_GAP (20px) from the dragged card
    const finalBox = { left: candidate.left, top: candidate.top, width, height };
    const bufferHighlights = [];
    otherCards.forEach(other => {
      const hl = buildBufferHighlightBetween(finalBox, other);
      if (hl) bufferHighlights.push(hl);
    });

    renderSnapGuides(filterValidGuides(snapped.guides, candidate), bufferHighlights);
    return candidate;
  }

  function cascadePushFrom(pusherDesc, visitedEls, anchorClock) {
    const others = getVisibleCards().filter(c => !c.isAnchor && !visitedEls.includes(c.el));
    others.forEach(other => {
      const ov = getBufferedOverlap(pusherDesc, other, BUFFER_GAP);
      if (!ov) return;

      let nextLeft = other.left;
      let nextTop = other.top;
      if (ov.minY <= ov.minX) {
        if (pusherDesc.centerY <= other.centerY) {
          nextTop = pusherDesc.bottom + BUFFER_GAP;
        } else {
          nextTop = pusherDesc.top - other.height - BUFFER_GAP;
        }
      } else {
        if (pusherDesc.centerX <= other.centerX) {
          nextLeft = pusherDesc.right + BUFFER_GAP;
        } else {
          nextLeft = pusherDesc.left - other.width - BUFFER_GAP;
        }
      }

      const remaining = others.filter(c => c.el !== other.el);
      if (isValidWidgetPlacement(nextLeft, nextTop, other.width, other.height, anchorClock, remaining)) {
        persistCardPosition(other, nextLeft, nextTop, true);
        visitedEls.push(other.el);
        cascadePushFrom(other, visitedEls, anchorClock);
      }
    });
  }

  /********************************************************************************
   * Non-Overlapping Slot Finder (For Opening/Spawning Cards & Default Positions)
   * Handles any Main Clock position (top, middle, or bottom of viewport).
   ********************************************************************************/
  function findAvailableSlot(cardEl, preferredSide = "left", fallbackWidth = 450, fallbackHeight = 160, existingCardsOverride = null) {
    const rect = cardEl ? cardEl.getBoundingClientRect() : { width: 0, height: 0 };
    const width = rect.width || (cardEl && cardEl.offsetWidth) || fallbackWidth;
    const height = rect.height || (cardEl && cardEl.offsetHeight) || fallbackHeight;

    const obstacles = existingCardsOverride || getVisibleCards(cardEl);
    const clockEl = document.querySelector(".clock");
    const clockRect = clockEl ? clockEl.getBoundingClientRect() : { left: 535, right: 1385, top: 80, bottom: 450, width: 850, height: 370 };

    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(MIN_TOP, window.innerHeight - height - VIEWPORT_MARGIN);

    const leftColX = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(clockRect.left - width - BUFFER_GAP, maxLeft)));
    const rightColX = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(clockRect.right + BUFFER_GAP, maxLeft)));

    const columnsToTry = preferredSide === "right"
      ? [rightColX, leftColX]
      : [leftColX, rightColX];

    function fitsInViewport(testLeft, testTop) {
      return (
        testLeft >= VIEWPORT_MARGIN - 1 &&
        testLeft + width <= window.innerWidth - VIEWPORT_MARGIN + 1 &&
        testTop >= MIN_TOP - 1 &&
        testTop + height <= window.innerHeight - VIEWPORT_MARGIN + 1
      );
    }

    function collidesWithAny(testLeft, testTop) {
      const box = { left: testLeft, top: testTop, width, height };
      for (let i = 0; i < obstacles.length; i++) {
        if (getBufferedOverlap(box, obstacles[i], BUFFER_GAP - 1)) {
          return obstacles[i];
        }
      }
      return null;
    }

    function scanColumn(colLeft, startY) {
      let candidateTop = Math.max(MIN_TOP, Math.round(startY));
      let safety = 0;
      while (candidateTop <= maxTop && safety < 30) {
        const blocker = collidesWithAny(colLeft, candidateTop);
        if (!blocker) {
          return clampToViewport(colLeft, candidateTop, width, height);
        }
        candidateTop = Math.round(blocker.bottom + BUFFER_GAP);
        safety++;
      }
      return null;
    }

    // 1. Try preferred column & opposite column starting at clock top, then from MIN_TOP
    //    (starting from MIN_TOP ensures space above a bottom-placed clock is used!)
    const clockTopStart = Math.max(MIN_TOP, Math.round(clockRect.top));
    const startPoints = clockTopStart > MIN_TOP + BUFFER_GAP
      ? [clockTopStart, MIN_TOP]
      : [MIN_TOP];

    for (let s = 0; s < startPoints.length; s++) {
      for (let c = 0; c < columnsToTry.length; c++) {
        const found = scanColumn(columnsToTry[c], startPoints[s]);
        if (found) return found;
      }
    }

    // 2. Try placing ABOVE the Main Clock (essential when clock is moved toward the bottom)
    const aboveClockBottomLimit = Math.round(clockRect.top - height - BUFFER_GAP);
    if (aboveClockBottomLimit >= MIN_TOP) {
      const aboveColsX = [
        Math.round(clockRect.left),
        Math.round(clockRect.right - width),
        Math.round(clockRect.left + (clockRect.width - width) / 2),
        leftColX,
        rightColX
      ];
      const aboveRowsY = [aboveClockBottomLimit, MIN_TOP];
      for (let r = 0; r < aboveRowsY.length; r++) {
        const y = aboveRowsY[r];
        for (let i = 0; i < aboveColsX.length; i++) {
          const x = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(aboveColsX[i], maxLeft)));
          if (fitsInViewport(x, y) && !collidesWithAny(x, y)) {
            return clampToViewport(x, y, width, height);
          }
        }
      }
    }

    // 3. Try placing BELOW the Main Clock
    const belowClockTop = Math.round(clockRect.bottom + BUFFER_GAP);
    if (belowClockTop <= maxTop) {
      const belowCandidatesX = [
        Math.round(clockRect.left),
        Math.round(clockRect.right - width),
        Math.round(clockRect.left + (clockRect.width - width) / 2),
        leftColX,
        rightColX
      ];
      for (let i = 0; i < belowCandidatesX.length; i++) {
        const x = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(belowCandidatesX[i], maxLeft)));
        if (fitsInViewport(x, belowClockTop) && !collidesWithAny(x, belowClockTop)) {
          return clampToViewport(x, belowClockTop, width, height);
        }
      }
    }

    // 4. General viewport scan fallback (finds any open pocket anywhere on screen)
    const stepX = 40;
    const stepY = 40;
    for (let y = MIN_TOP; y <= maxTop; y += stepY) {
      for (let x = VIEWPORT_MARGIN; x <= maxLeft; x += stepX) {
        if (!collidesWithAny(x, y)) {
          return clampToViewport(x, y, width, height);
        }
      }
    }

    // Final fallback: clamped preferred column at top of viewport
    return clampToViewport(columnsToTry[0], MIN_TOP, width, height);
  }

  /********************************************************************************
   * Smart Column Reflow:
   *  1. onCardGeometryChanged(changedEl, prevRect):
   *     - If card grew taller (expand, add item, first lap, resize): pushes
   *       cards stacked below it downward to maintain BUFFER_GAP (20px).
   *     - If card shrank (collapse, remove item, reset laps): pulls cards
   *       stacked below it upward to maintain BUFFER_GAP (20px).
   *  2. onCardClosed(closedRect):
   *     - When a card is closed/dismissed, slides any cards stacked below it
   *       in the same column upward so remaining cards don't look stranded.
   ********************************************************************************/
  function areHorizontallyAligned(rectA, rectB) {
    const overlap = Math.min(rectA.left + rectA.width, rectB.left + rectB.width) - Math.max(rectA.left, rectB.left);
    const minW = Math.min(rectA.width, rectB.width);
    return overlap > minW * 0.4;
  }

  function onCardGeometryChanged(changedEl, prevRect = null) {
    if (!changedEl || !isElementVisible(changedEl)) return;

    const currentDesc = getCardDescriptor(changedEl);
    const allCards = getVisibleCards(changedEl);
    const anchorClock = allCards.find(c => c.isAnchor);
    const movableCards = allCards
      .filter(c => !c.isAnchor)
      .sort((a, b) => a.top - b.top);

    // 1. If card was shrunk (e.g. collapsed) and we have its previous rect, compact cards that were directly below it
    if (prevRect && prevRect.height > currentDesc.height + 4) {
      let prevBottomCursor = prevRect.top + prevRect.height;
      let newBottomCursor = currentDesc.bottom;

      movableCards.forEach(card => {
        if (!areHorizontallyAligned(currentDesc, card)) return;
        const gapFromPrev = card.top - prevBottomCursor;
        if (gapFromPrev >= -10 && gapFromPrev <= BUFFER_GAP * 2.5) {
          const targetTop = newBottomCursor + BUFFER_GAP;
          const otherMovables = movableCards.filter(c => c.el !== card.el);
          if (isValidWidgetPlacement(card.left, targetTop, card.width, card.height, anchorClock, otherMovables)) {
            prevBottomCursor = card.bottom;
            persistCardPosition(card, card.left, targetTop, true);
            newBottomCursor = card.bottom;
          }
        }
      });
    }

    // 2. Sequential column pass for cards aligned with changedEl below its top edge
    let columnBottomCursor = currentDesc.bottom;
    movableCards.forEach(card => {
      if (!areHorizontallyAligned(currentDesc, card)) return;
      if (card.bottom <= currentDesc.top + 4) return;

      const minAllowedTop = columnBottomCursor + BUFFER_GAP;
      if (card.top < minAllowedTop) {
        if (isValidWidgetPlacement(card.left, minAllowedTop, card.width, card.height, anchorClock)) {
          persistCardPosition(card, card.left, minAllowedTop, true);
        } else {
          // Even if viewport is short or Main Clock is below, only clamp if it stays clear of both currentDesc and Main Clock
          const clamped = clampToViewport(card.left, minAllowedTop, card.width, card.height);
          const clampedBox = { left: clamped.left, top: clamped.top, width: card.width, height: card.height };
          const hitsCurrent = getBufferedOverlap(clampedBox, currentDesc, BUFFER_GAP - 2);
          const hitsClock = anchorClock && getBufferedOverlap(clampedBox, anchorClock, BUFFER_GAP - 2);
          if (!hitsCurrent && !hitsClock) {
            persistCardPosition(card, clamped.left, clamped.top, true);
          } else {
            const altSlot = findAvailableSlot(card.el, currentDesc.centerX < window.innerWidth / 2 ? "right" : "left", card.width, card.height);
            persistCardPosition(card, altSlot.left, altSlot.top, true);
          }
        }
      }
      if (areHorizontallyAligned(currentDesc, card)) {
        columnBottomCursor = Math.max(columnBottomCursor, card.bottom);
      }
    });

    // 3. Handle any horizontal overlap when widening a card (e.g. resizing To-Do width)
    movableCards.forEach(card => {
      const ov = getBufferedOverlap(currentDesc, card, BUFFER_GAP);
      if (ov && !areHorizontallyAligned(currentDesc, card)) {
        const targetLeft = currentDesc.centerX <= card.centerX
          ? currentDesc.right + BUFFER_GAP
          : currentDesc.left - card.width - BUFFER_GAP;
        if (isValidWidgetPlacement(targetLeft, card.top, card.width, card.height, anchorClock)) {
          persistCardPosition(card, targetLeft, card.top, true);
          cascadePushFrom(card, [changedEl, card.el], anchorClock);
        }
      }
    });
  }

  function onCardClosed(closedRect) {
    if (!closedRect || typeof closedRect.top !== "number") return;

    const allCards = getVisibleCards();
    const anchorClock = allCards.find(c => c.isAnchor);
    const clockTop = anchorClock ? anchorClock.top : 80;

    // Find all movable cards in the same vertical column that were below the closed card
    const columnCards = allCards
      .filter(c => !c.isAnchor && areHorizontallyAligned(closedRect, c))
      .sort((a, b) => a.top - b.top);

    if (columnCards.length === 0) return;

    // Determine the top anchor for the compacted stack in this column
    const cardsAbove = columnCards.filter(c => c.bottom <= closedRect.top + 8);
    const cardsBelow = columnCards.filter(c => c.top >= closedRect.top - 8);

    if (cardsBelow.length === 0) return;

    let currentTopCursor = cardsAbove.length > 0
      ? cardsAbove[cardsAbove.length - 1].bottom + BUFFER_GAP
      : Math.max(MIN_TOP, Math.min(closedRect.top, clockTop));

    cardsBelow.forEach(card => {
      if (card.top > currentTopCursor + 2) {
        const otherMovables = allCards.filter(c => !c.isAnchor && c.el !== card.el);
        if (isValidWidgetPlacement(card.left, currentTopCursor, card.width, card.height, anchorClock, otherMovables)) {
          persistCardPosition(card, card.left, currentTopCursor, true);
        }
      }
      currentTopCursor = card.bottom + BUFFER_GAP;
    });
  }

  /********************************************************************************
   * Tidy Layout: One-Click Clean Balanced Arrangement Around the Main Clock
   ********************************************************************************/
  function tidyLayout() {
    clearSnapGuides();

    const clockEl = document.querySelector(".clock");
    let clockRect = { left: 535, right: 1385, top: 80, bottom: 450, width: 850, height: 370 };

    if (clockEl && isElementVisible(clockEl)) {
      // If the Main Clock was manually moved, keep its position or snap it cleanly to horizontal center if near center
      const rawClockRect = clockEl.getBoundingClientRect();
      clockRect = {
        left: rawClockRect.left,
        right: rawClockRect.right,
        top: rawClockRect.top,
        bottom: rawClockRect.bottom,
        width: rawClockRect.width,
        height: rawClockRect.height
      };
    }

    const placedObstacles = clockEl && isElementVisible(clockEl)
      ? [getCardDescriptor(clockEl)]
      : [];

    // 1. Left Column Priority: To-Do List (if visible), followed by Stopwatches
    const todoEl = document.getElementById("todo-container");
    if (todoEl && isElementVisible(todoEl)) {
      const todoDesc = getCardDescriptor(todoEl);
      const slot = findAvailableSlot(todoEl, "left", todoDesc.width, todoDesc.height, placedObstacles);
      persistCardPosition(todoDesc, slot.left, slot.top, true);
      placedObstacles.push(todoDesc);
    }

    document.querySelectorAll(".stopwatch-card").forEach(swEl => {
      if (!isElementVisible(swEl)) return;
      const swDesc = getCardDescriptor(swEl);
      const slot = findAvailableSlot(swEl, "left", swDesc.width, swDesc.height, placedObstacles);
      persistCardPosition(swDesc, slot.left, slot.top, true);
      placedObstacles.push(swDesc);
    });

    // 2. Right Column Priority: Countdown Alarms
    document.querySelectorAll(".timer-card").forEach(timerEl => {
      if (!isElementVisible(timerEl)) return;
      const timerDesc = getCardDescriptor(timerEl);
      const slot = findAvailableSlot(timerEl, "right", timerDesc.width, timerDesc.height, placedObstacles);
      persistCardPosition(timerDesc, slot.left, slot.top, true);
      placedObstacles.push(timerDesc);
    });
  }

  /********************************************************************************
   * Initialization
   ********************************************************************************/
  function init() {
    ensureGuideOverlay();

    const tidyBtn = document.getElementById("tidy-layout-btn");
    if (tidyBtn) {
      tidyBtn.addEventListener("click", function () {
        tidyLayout();
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.WebClockSnapLayout = {
    BUFFER_GAP,
    VIEWPORT_MARGIN,
    MIN_TOP,
    resolveDragPosition,
    clearSnapGuides,
    findAvailableSlot,
    onCardGeometryChanged,
    onCardClosed,
    tidyLayout,
    getVisibleCards,
    getCardDescriptor
  };
})();
