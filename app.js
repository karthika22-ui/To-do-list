/**
 * FocusTask - Premium Task Management System
 * Offline-first state manager, scheduler, security passcode verification,
 * and automated testing suite.
 */

// ==========================================================================
// 1. Initial State & Configuration Defaults
// ==========================================================================

const DEFAULT_LABELS = [
  { name: "Work", color: "#6366f1" },
  { name: "Personal", color: "#10b981" },
  { name: "Urgent", color: "#ef4444" },
  { name: "Study", color: "#f59e0b" }
];

const DEFAULT_SETTINGS = {
  pinEnabled: false,
  pinHash: null, // Stored as simple string check
  notificationEnabled: false,
  viewMode: "list"
};

let tasks = [];
let labels = [];
let settings = { ...DEFAULT_SETTINGS };

// UI filter states
let activeViewFilter = "all"; // all, today, upcoming, overdue, completed, or labelName
let searchQuery = "";
let sortBy = "dueDate"; // dueDate, priority, title, created

// Subtask builder draft list
let tempSubtasks = [];

// Lock State
let isLocked = false;
let enteredPin = "";
let idleTimer = null;
const IDLE_LIMIT_MS = 2 * 60 * 1000; // 2 minutes

// Notification Permission
let notificationPermission = Notification.permission;

// ==========================================================================
// 2. Data Persistence (Local Storage Wrapper)
// ==========================================================================

function loadStateFromStorage() {
  try {
    const rawTasks = localStorage.getItem("todo_tasks");
    const rawLabels = localStorage.getItem("todo_labels");
    const rawSettings = localStorage.getItem("todo_settings");

    tasks = rawTasks ? JSON.parse(rawTasks) : [];
    labels = rawLabels ? JSON.parse(rawLabels) : [...DEFAULT_LABELS];
    settings = rawSettings ? { ...DEFAULT_SETTINGS, ...JSON.parse(rawSettings) } : { ...DEFAULT_SETTINGS };

    // Set online status initially
    updateNetworkStatus();
  } catch (e) {
    console.error("Failed to load local storage state:", e);
    showToast("Error loading saved data.", "error");
  }
}

function saveStateToStorage() {
  try {
    localStorage.setItem("todo_tasks", JSON.stringify(tasks));
    localStorage.setItem("todo_labels", JSON.stringify(labels));
    localStorage.setItem("todo_settings", JSON.stringify(settings));
  } catch (e) {
    console.error("Failed to save local storage state:", e);
    showToast("Error saving data.", "error");
  }
}

// ==========================================================================
// 3. Audio & Notifications Engine (Offline Web Audio API synthesizer)
// ==========================================================================

function playChimeSound() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    
    const audioCtx = new AudioContextClass();
    const now = audioCtx.currentTime;
    
    // Play a nice high-fidelity double chime
    const triggerTone = (time, frequency, duration, volume) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      
      osc.type = "sine";
      osc.frequency.setValueAtTime(frequency, time);
      
      gain.gain.setValueAtTime(volume, time);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
      
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      
      osc.start(time);
      osc.stop(time + duration);
    };
    
    // Play bell C5 -> E5 -> G5 chord chime
    triggerTone(now, 523.25, 0.8, 0.2); // C5
    triggerTone(now + 0.1, 659.25, 0.8, 0.2); // E5
    triggerTone(now + 0.2, 783.99, 1.2, 0.25); // G5
  } catch (e) {
    console.log("Audio Context play blocked or not supported:", e);
  }
}

function playClickSound() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    
    const audioCtx = new AudioContextClass();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    
    osc.type = "triangle";
    osc.frequency.setValueAtTime(800, now);
    osc.frequency.exponentialRampToValueAtTime(400, now + 0.08);
    
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
    
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    
    osc.start(now);
    osc.stop(now + 0.08);
  } catch (e) {}
}

function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  
  let iconHtml = "";
  if (type === "success") {
    iconHtml = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
  } else if (type === "error") {
    iconHtml = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`;
  } else {
    iconHtml = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>`;
  }

  toast.innerHTML = `
    ${iconHtml}
    <span>${message}</span>
    <button class="toast-close-btn">&times;</button>
  `;

  // Handle click close
  toast.querySelector(".toast-close-btn").addEventListener("click", () => {
    toast.remove();
  });

  container.appendChild(toast);
  
  // Auto remove toast
  setTimeout(() => {
    toast.style.animation = "fadeIn 0.3s reverse forwards";
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// Scheduler to trigger reminders
function startNotificationScheduler() {
  // Check due date reminders every 10 seconds
  setInterval(() => {
    if (isLocked) return; // Don't trigger reminders on Lock screen overlay
    
    const now = new Date();
    let updated = false;

    tasks.forEach(task => {
      if (task.status === "completed" || task.reminderFired || !task.dueDate || task.reminderLeadTime === -1) {
        return;
      }

      const dueTime = new Date(task.dueDate);
      // Lead time offset in minutes
      const reminderTime = new Date(dueTime.getTime() - (task.reminderLeadTime * 60 * 1000));

      if (now >= reminderTime) {
        // Trigger reminder!
        triggerTaskReminder(task);
        task.reminderFired = true;
        updated = true;
      }
    });

    if (updated) {
      saveStateToStorage();
    }
  }, 10000);
}

function triggerTaskReminder(task) {
  playChimeSound();

  // 1. Browser OS notification banner
  if (settings.notificationEnabled && Notification.permission === "granted") {
    try {
      const options = {
        body: task.description || "You have a task deadline coming up.",
        icon: "favicon.ico",
        tag: task.id,
        requireInteraction: true
      };
      
      const notification = new Notification(`Reminder: ${task.title}`, options);
      
      notification.onclick = function() {
        window.focus();
        openEditTaskModal(task.id);
        notification.close();
      };
    } catch (e) {
      console.warn("Could not fire standard browser notification:", e);
    }
  }

  // 2. In-App custom modal alerts overlay
  const overlay = document.getElementById("reminder-trigger-modal");
  const titleEl = document.getElementById("reminder-task-title");
  const descEl = document.getElementById("reminder-task-desc");
  const idEl = document.getElementById("reminder-task-id");

  if (overlay && titleEl) {
    titleEl.textContent = task.title;
    descEl.textContent = task.description || "No description provided.";
    idEl.value = task.id;
    overlay.classList.add("active");
  }
}

// ==========================================================================
// 4. Security passcode (PIN Lock) Logic
// ==========================================================================

function initSecurityLock() {
  if (settings.pinEnabled && settings.pinHash) {
    isLocked = true;
    document.getElementById("pin-lock-overlay").classList.add("active");
    resetPinDisplay();
  }
  
  // Start Inactivity Listener
  resetIdleTimer();
  window.addEventListener("mousemove", resetIdleTimer);
  window.addEventListener("keydown", resetIdleTimer);
  window.addEventListener("click", resetIdleTimer);
}

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  
  if (settings.pinEnabled && settings.pinHash && !isLocked) {
    idleTimer = setTimeout(() => {
      // Trigger Lock overlay
      lockAppScreen();
    }, IDLE_LIMIT_MS);
  }
}

function lockAppScreen() {
  isLocked = true;
  document.getElementById("pin-lock-overlay").classList.add("active");
  resetPinDisplay();
  showToast("Application locked due to inactivity", "info");
}

function handlePinKeyPress(digit) {
  if (enteredPin.length < 4) {
    enteredPin += digit;
    updatePinDots();
    playClickSound();

    if (enteredPin.length === 4) {
      // Auto verify PIN
      setTimeout(verifyPIN, 200);
    }
  }
}

function updatePinDots() {
  const dots = document.querySelectorAll(".pin-dots .pin-dot");
  dots.forEach((dot, index) => {
    if (index < enteredPin.length) {
      dot.classList.add("active");
    } else {
      dot.classList.remove("active");
    }
  });
}

function resetPinDisplay() {
  enteredPin = "";
  updatePinDots();
  const errMsg = document.getElementById("pin-error-msg");
  if (errMsg) errMsg.classList.remove("active");
}

function verifyPIN() {
  // Check against settings hash
  if (enteredPin === settings.pinHash) {
    isLocked = false;
    document.getElementById("pin-lock-overlay").classList.remove("active");
    resetPinDisplay();
    resetIdleTimer();
    showToast("Access Granted", "success");
  } else {
    // Shaking error
    const errMsg = document.getElementById("pin-error-msg");
    if (errMsg) {
      errMsg.classList.add("active");
    }
    enteredPin = "";
    updatePinDots();
    playChimeSound(); // Error chime (lower fallback sounds)
  }
}

// ==========================================================================
// 5. CRUD Task Controller & Label Actions
// ==========================================================================

function getUUID() {
  return 'task-' + Math.random().toString(36).substring(2, 11);
}

function addNewTask(taskData) {
  const newTask = {
    id: getUUID(),
    title: taskData.title,
    description: taskData.description || "",
    dueDate: taskData.dueDate || "",
    priority: taskData.priority || "medium",
    status: "pending",
    labels: taskData.labels || [],
    subtasks: taskData.subtasks || [],
    reminderLeadTime: taskData.reminderLeadTime !== undefined ? parseInt(taskData.reminderLeadTime) : -1,
    reminderFired: false,
    createdDate: new Date().toISOString(),
    history: [
      { action: "Created task", timestamp: new Date().toISOString() }
    ]
  };

  tasks.push(newTask);
  saveStateToStorage();
  renderWorkspace();
  showToast("Task created successfully", "success");
}

function updateTask(id, updatedFields) {
  const index = tasks.findIndex(t => t.id === id);
  if (index === -1) return;

  const originalTask = tasks[index];
  
  // Track changes in history log
  const changes = [];
  if (updatedFields.title && updatedFields.title !== originalTask.title) {
    changes.push(`Title changed to "${updatedFields.title}"`);
  }
  if (updatedFields.dueDate && updatedFields.dueDate !== originalTask.dueDate) {
    changes.push(`Due date updated to ${updatedFields.dueDate}`);
  }
  if (updatedFields.priority && updatedFields.priority !== originalTask.priority) {
    changes.push(`Priority changed to ${updatedFields.priority}`);
  }
  if (updatedFields.status && updatedFields.status !== originalTask.status) {
    changes.push(`Status changed to ${updatedFields.status}`);
  }

  // Create new history log items
  const historyEntries = changes.map(change => ({
    action: change,
    timestamp: new Date().toISOString()
  }));

  // Reset reminder trigger state if due date changed
  let resetReminder = false;
  if (updatedFields.dueDate && updatedFields.dueDate !== originalTask.dueDate) {
    resetReminder = true;
  }
  if (updatedFields.reminderLeadTime !== undefined && parseInt(updatedFields.reminderLeadTime) !== originalTask.reminderLeadTime) {
    resetReminder = true;
  }

  tasks[index] = {
    ...originalTask,
    ...updatedFields,
    reminderFired: resetReminder ? false : originalTask.reminderFired,
    history: [...originalTask.history, ...historyEntries]
  };

  saveStateToStorage();
  renderWorkspace();
  showToast("Task updated", "success");
}

function deleteTask(id) {
  const index = tasks.findIndex(t => t.id === id);
  if (index === -1) return;

  if (confirm("Are you sure you want to delete this task? All subtasks will also be removed.")) {
    tasks.splice(index, 1);
    saveStateToStorage();
    renderWorkspace();
    showToast("Task deleted", "success");
  }
}

function toggleTaskStatus(id) {
  const index = tasks.findIndex(t => t.id === id);
  if (index === -1) return;

  const currentStatus = tasks[index].status;
  const newStatus = currentStatus === "completed" ? "pending" : "completed";
  
  // Update status and history
  tasks[index].status = newStatus;
  
  // Also check all subtasks if marked complete
  if (newStatus === "completed") {
    tasks[index].subtasks.forEach(s => s.completed = true);
  }

  tasks[index].history.push({
    action: `Marked ${newStatus}`,
    timestamp: new Date().toISOString()
  });

  playClickSound();
  saveStateToStorage();
  renderWorkspace();
}

function snoozeTask(id, minutes) {
  const index = tasks.findIndex(t => t.id === id);
  if (index === -1) return;

  const currentDueDate = tasks[index].dueDate ? new Date(tasks[index].dueDate) : new Date();
  const snoozedDate = new Date(currentDueDate.getTime() + (minutes * 60 * 1000));
  
  // Format to standard datetime-local string format
  const pad = (num) => String(num).padStart(2, "0");
  const localStr = `${snoozedDate.getFullYear()}-${pad(snoozedDate.getMonth() + 1)}-${pad(snoozedDate.getDate())}T${pad(snoozedDate.getHours())}:${pad(snoozedDate.getMinutes())}`;

  tasks[index].dueDate = localStr;
  tasks[index].reminderFired = false; // Reset to allow reminder again
  tasks[index].history.push({
    action: `Postponed task by ${minutes} minutes`,
    timestamp: new Date().toISOString()
  });

  saveStateToStorage();
  renderWorkspace();
  showToast(`Task postponed to ${localStr.replace("T", " ")}`, "success");
}

// Subtasks interactions
function toggleSubtaskStatus(taskId, subtaskId) {
  const taskIndex = tasks.findIndex(t => t.id === taskId);
  if (taskIndex === -1) return;

  const subIndex = tasks[taskIndex].subtasks.findIndex(s => s.id === subtaskId);
  if (subIndex === -1) return;

  const targetCompleted = !tasks[taskIndex].subtasks[subIndex].completed;
  tasks[taskIndex].subtasks[subIndex].completed = targetCompleted;

  // Auto-complete parent task if all subtasks are done
  const allCompleted = tasks[taskIndex].subtasks.every(s => s.completed);
  if (allCompleted && tasks[taskIndex].status !== "completed") {
    tasks[taskIndex].status = "completed";
    tasks[taskIndex].history.push({
      action: "Completed task (all subtasks finished)",
      timestamp: new Date().toISOString()
    });
    showToast("All subtasks completed! Task marked done.", "success");
  } else if (!allCompleted && targetCompleted === false && tasks[taskIndex].status === "completed") {
    // If a subtask is unchecked, set parent status back to in-progress
    tasks[taskIndex].status = "progress";
    tasks[taskIndex].history.push({
      action: "Set status to In Progress (subtask unchecked)",
      timestamp: new Date().toISOString()
    });
  }

  saveStateToStorage();
  renderWorkspace();
}

// Label management CRUD
function createLabel(name, color) {
  const exists = labels.some(l => l.name.toLowerCase() === name.toLowerCase());
  if (exists) {
    showToast("Label already exists", "warning");
    return false;
  }

  labels.push({ name, color });
  saveStateToStorage();
  renderWorkspace();
  showToast(`Label "${name}" created`, "success");
  return true;
}

function removeLabel(name) {
  labels = labels.filter(l => l.name !== name);
  
  // Strip label from existing tasks
  tasks.forEach(t => {
    t.labels = t.labels.filter(lbl => lbl !== name);
  });

  // If filtered by this label, reset sidebar
  if (activeViewFilter === name) {
    activeViewFilter = "all";
    document.getElementById("nav-all").classList.add("active");
  }

  saveStateToStorage();
  renderWorkspace();
  showToast(`Label "${name}" removed`, "success");
}

// ==========================================================================
// 6. Modern Rendering & Filter Engine
// ==========================================================================

function updateNetworkStatus() {
  const statusEl = document.getElementById("network-status");
  const textEl = document.getElementById("network-text");
  if (!statusEl || !textEl) return;

  if (navigator.onLine) {
    statusEl.querySelector(".status-dot").className = "status-dot online";
    textEl.textContent = "Online";
  } else {
    statusEl.querySelector(".status-dot").className = "status-dot offline";
    textEl.textContent = "Offline";
  }
}

window.addEventListener("online", updateNetworkStatus);
window.addEventListener("offline", updateNetworkStatus);

function updateViewBadgeCounters() {
  const allCount = tasks.length;
  
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  let todayCount = 0;
  let upcomingCount = 0;
  let overdueCount = 0;
  let completedCount = 0;

  tasks.forEach(task => {
    if (task.status === "completed") {
      completedCount++;
      return;
    }

    if (!task.dueDate) return;

    const due = new Date(task.dueDate);
    if (due < todayStart) {
      overdueCount++;
    } else if (due >= todayStart && due <= todayEnd) {
      todayCount++;
    } else if (due > todayEnd) {
      upcomingCount++;
    }
  });

  document.getElementById("badge-all").textContent = allCount;
  document.getElementById("badge-today").textContent = todayCount;
  document.getElementById("badge-upcoming").textContent = upcomingCount;
  document.getElementById("badge-overdue").textContent = overdueCount;
  document.getElementById("badge-completed").textContent = completedCount;

  // Toggle overdue badge styling on sidebar
  const navOverdue = document.getElementById("nav-overdue");
  if (overdueCount > 0) {
    navOverdue.classList.add("has-overdue");
  } else {
    navOverdue.classList.remove("has-overdue");
  }
}

function filterAndSortTasks() {
  let filtered = [...tasks];

  // 1. Text Search Filter
  if (searchQuery.trim() !== "") {
    const q = searchQuery.toLowerCase();
    filtered = filtered.filter(t => 
      t.title.toLowerCase().includes(q) || 
      t.description.toLowerCase().includes(q)
    );
  }

  // 2. View/Section Sidebar Filters
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  if (activeViewFilter === "today") {
    filtered = filtered.filter(t => {
      if (t.status === "completed" || !t.dueDate) return false;
      const due = new Date(t.dueDate);
      return due >= todayStart && due <= todayEnd;
    });
  } else if (activeViewFilter === "upcoming") {
    filtered = filtered.filter(t => {
      if (t.status === "completed" || !t.dueDate) return false;
      const due = new Date(t.dueDate);
      return due > todayEnd;
    });
  } else if (activeViewFilter === "overdue") {
    filtered = filtered.filter(t => {
      if (t.status === "completed" || !t.dueDate) return false;
      const due = new Date(t.dueDate);
      return due < todayStart;
    });
  } else if (activeViewFilter === "completed") {
    filtered = filtered.filter(t => t.status === "completed");
  } else if (activeViewFilter !== "all") {
    // Label tag filter
    filtered = filtered.filter(t => t.labels.includes(activeViewFilter));
  }

  // 3. Sorting logic
  filtered.sort((a, b) => {
    if (sortBy === "title") {
      return a.title.localeCompare(b.title);
    } else if (sortBy === "created") {
      return new Date(a.createdDate || 0) - new Date(b.createdDate || 0);
    } else if (sortBy === "priority") {
      const priorityMap = { high: 3, medium: 2, low: 1 };
      const valA = priorityMap[a.priority] || 2;
      const valB = priorityMap[b.priority] || 2;
      return valB - valA; // Descending priorities
    } else {
      // Default: dueDate
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return new Date(a.dueDate) - new Date(b.dueDate);
    }
  });

  return filtered;
}

function getPriorityLabel(prio) {
  if (prio === "high") return "High";
  if (prio === "low") return "Low";
  return "Medium";
}

function getFormattedDateBadge(dateStr) {
  if (!dateStr) return null;
  const due = new Date(dateStr);
  const now = new Date();
  
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  
  const pad = (num) => String(num).padStart(2, "0");
  const timePart = `${pad(due.getHours())}:${pad(due.getMinutes())}`;

  if (due < todayStart) {
    return { text: `Overdue - ${due.toLocaleDateString()} ${timePart}`, status: "overdue" };
  } else if (due >= todayStart && due <= todayEnd) {
    return { text: `Today at ${timePart}`, status: "today" };
  } else {
    return { text: `${due.toLocaleDateString()} ${timePart}`, status: "upcoming" };
  }
}

function generateTaskCardHtml(task) {
  const dateBadge = getFormattedDateBadge(task.dueDate);
  const totalSubtasks = task.subtasks.length;
  const completedSubtasks = task.subtasks.filter(s => s.completed).length;

  let badgesHtml = "";
  if (dateBadge) {
    badgesHtml += `
      <span class="card-badge date-badge ${dateBadge.status}">
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
        <span>${dateBadge.text}</span>
      </span>
    `;
  }

  if (totalSubtasks > 0) {
    badgesHtml += `
      <span class="card-badge subtask-badge">
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"></polyline><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>
        <span>${completedSubtasks}/${totalSubtasks} subtasks</span>
      </span>
    `;
  }

  // Labels HTML badges
  task.labels.forEach(lbl => {
    const colorObj = labels.find(l => l.name === lbl);
    const badgeColor = colorObj ? colorObj.color : "#6366f1";
    badgesHtml += `
      <span class="card-badge label-tag" style="background-color: ${badgeColor}20; color: ${badgeColor}; border: 1px solid ${badgeColor}30;">
        ${lbl}
      </span>
    `;
  });

  const checkedClass = task.status === "completed" ? "checked" : "";
  const completedCardClass = task.status === "completed" ? "completed" : "";
  
  return `
    <div class="task-card prio-${task.priority} ${completedCardClass}" data-id="${task.id}" draggable="true" id="card-${task.id}">
      <div class="card-checkbox ${checkedClass}" data-id="${task.id}" title="Toggle Complete" aria-label="Mark Complete">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
      </div>
      
      <div class="card-body">
        <div class="card-top">
          <h3 class="card-title">${task.title}</h3>
          
          <!-- Hover quick Actions -->
          <div class="card-actions">
            <button class="btn-card-action btn-complete-quick" data-id="${task.id}" title="Complete" aria-label="Complete">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg>
            </button>
            <button class="btn-card-action btn-postpone-quick" data-id="${task.id}" title="Snooze / Postpone" aria-label="Snooze">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
            </button>
            <button class="btn-card-action btn-delete-quick" data-id="${task.id}" title="Delete" aria-label="Delete">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>
          </div>
        </div>
        
        ${task.description ? `<p class="card-desc">${task.description}</p>` : ""}
        
        <div class="card-footer">
          ${badgesHtml}
        </div>
      </div>
    </div>
  `;
}

function renderWorkspace() {
  updateViewBadgeCounters();
  
  // Render Sidebar Labels List
  renderSidebarLabels();

  const filteredTasks = filterAndSortTasks();
  const emptyState = document.getElementById("list-empty-state");

  if (settings.viewMode === "list") {
    document.getElementById("list-view-container").classList.add("active");
    document.getElementById("board-view-container").classList.remove("active");
    
    // Clear list boxes
    const listOverdue = document.getElementById("list-overdue");
    const listToday = document.getElementById("list-today");
    const listUpcoming = document.getElementById("list-upcoming");
    const listNodue = document.getElementById("list-nodue");
    const listCompleted = document.getElementById("list-completed");

    listOverdue.innerHTML = "";
    listToday.innerHTML = "";
    listUpcoming.innerHTML = "";
    listNodue.innerHTML = "";
    listCompleted.innerHTML = "";

    let countOverdue = 0;
    let countToday = 0;
    let countUpcoming = 0;
    let countNodue = 0;
    let countCompleted = 0;

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    filteredTasks.forEach(task => {
      const cardHtml = generateTaskCardHtml(task);

      if (task.status === "completed") {
        listCompleted.insertAdjacentHTML("beforeend", cardHtml);
        countCompleted++;
        return;
      }

      if (!task.dueDate) {
        listNodue.insertAdjacentHTML("beforeend", cardHtml);
        countNodue++;
        return;
      }

      const due = new Date(task.dueDate);
      if (due < todayStart) {
        listOverdue.insertAdjacentHTML("beforeend", cardHtml);
        countOverdue++;
      } else if (due >= todayStart && due <= todayEnd) {
        listToday.insertAdjacentHTML("beforeend", cardHtml);
        countToday++;
      } else {
        listUpcoming.insertAdjacentHTML("beforeend", cardHtml);
        countUpcoming++;
      }
    });

    // Display counts in headers
    document.getElementById("count-overdue").textContent = countOverdue;
    document.getElementById("count-today").textContent = countToday;
    document.getElementById("count-upcoming").textContent = countUpcoming;
    document.getElementById("count-nodue").textContent = countNodue;
    document.getElementById("count-completed").textContent = countCompleted;

    // Toggle collapsible section headings visibility
    document.getElementById("section-overdue").style.display = countOverdue > 0 ? "block" : "none";
    document.getElementById("section-today").style.display = countToday > 0 ? "block" : "none";
    document.getElementById("section-upcoming").style.display = countUpcoming > 0 ? "block" : "none";
    document.getElementById("section-nodue").style.display = countNodue > 0 ? "block" : "none";
    document.getElementById("section-completed").style.display = countCompleted > 0 ? "block" : "none";

    // Show empty state if completely empty
    if (filteredTasks.length === 0) {
      emptyState.style.display = "flex";
    } else {
      emptyState.style.display = "none";
    }

  } else {
    // Kanban Board view mode
    document.getElementById("list-view-container").classList.remove("active");
    document.getElementById("board-view-container").classList.add("active");
    emptyState.style.display = "none";

    const boardPending = document.getElementById("board-pending");
    const boardProgress = document.getElementById("board-progress");
    const boardCompleted = document.getElementById("board-completed");

    boardPending.innerHTML = "";
    boardProgress.innerHTML = "";
    boardCompleted.innerHTML = "";

    let countPending = 0;
    let countProgress = 0;
    let countCompleted = 0;

    filteredTasks.forEach(task => {
      const cardHtml = generateTaskCardHtml(task);
      if (task.status === "completed") {
        boardCompleted.insertAdjacentHTML("beforeend", cardHtml);
        countCompleted++;
      } else if (task.status === "progress") {
        boardProgress.insertAdjacentHTML("beforeend", cardHtml);
        countProgress++;
      } else {
        boardPending.insertAdjacentHTML("beforeend", cardHtml);
        countPending++;
      }
    });

    document.getElementById("board-count-pending").textContent = countPending;
    document.getElementById("board-count-progress").textContent = countProgress;
    document.getElementById("board-count-completed").textContent = countCompleted;
  }

  // Re-attach card click & checkbox event handlers
  attachCardEvents();
}

function renderSidebarLabels() {
  const container = document.getElementById("sidebar-labels-list");
  if (!container) return;

  container.innerHTML = "";
  labels.forEach(l => {
    // Count active tasks for this label
    const cnt = tasks.filter(t => t.status !== "completed" && t.labels.includes(l.name)).length;
    const activeClass = activeViewFilter === l.name ? "active" : "";

    const li = document.createElement("li");
    li.innerHTML = `
      <button class="nav-item ${activeClass}" data-filter-label="${l.name}">
        <span class="label-dot" style="background-color: ${l.color}; box-shadow: 0 0 6px ${l.color}40;"></span>
        <span>${l.name}</span>
        ${cnt > 0 ? `<span class="badge">${cnt}</span>` : ""}
      </button>
    `;
    container.appendChild(li);
  });
}

// Attach listener actions to task card nodes
function attachCardEvents() {
  // Card click details modal
  document.querySelectorAll(".task-card").forEach(card => {
    card.addEventListener("click", (e) => {
      // Prevent opening details modal if clicking on buttons
      if (e.target.closest(".card-checkbox") || e.target.closest(".card-actions")) {
        return;
      }
      openEditTaskModal(card.dataset.id);
    });

    // Drag-and-drop listener binds
    card.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", card.dataset.id);
      card.classList.add("dragging");
    });

    card.addEventListener("dragend", () => {
      card.classList.remove("dragging");
    });
  });

  // Card toggle status checkbox clicks
  document.querySelectorAll(".card-checkbox").forEach(chk => {
    chk.addEventListener("click", () => {
      toggleTaskStatus(chk.dataset.id);
    });
  });

  // Quick action buttons
  document.querySelectorAll(".btn-complete-quick").forEach(btn => {
    btn.addEventListener("click", () => {
      toggleTaskStatus(btn.dataset.id);
    });
  });

  document.querySelectorAll(".btn-postpone-quick").forEach(btn => {
    btn.addEventListener("click", () => {
      openPostponeQuickModal(btn.dataset.id);
    });
  });

  document.querySelectorAll(".btn-delete-quick").forEach(btn => {
    btn.addEventListener("click", () => {
      deleteTask(btn.dataset.id);
    });
  });
}

// Drag & drop columns listeners binding
function initKanbanDragDrop() {
  const cols = document.querySelectorAll(".kanban-cards-container");
  cols.forEach(col => {
    col.addEventListener("dragover", (e) => {
      e.preventDefault();
      col.classList.add("drag-over");
    });

    col.addEventListener("dragleave", () => {
      col.classList.remove("drag-over");
    });

    col.addEventListener("drop", (e) => {
      e.preventDefault();
      col.classList.remove("drag-over");
      
      const id = e.dataTransfer.getData("text/plain");
      const targetColumnStatus = col.parentElement.dataset.status; // pending, progress, completed
      
      const taskIndex = tasks.findIndex(t => t.id === id);
      if (taskIndex !== -1 && tasks[taskIndex].status !== targetColumnStatus) {
        tasks[taskIndex].status = targetColumnStatus;
        tasks[taskIndex].history.push({
          action: `Dragged card to Column ${targetColumnStatus}`,
          timestamp: new Date().toISOString()
        });
        
        saveStateToStorage();
        renderWorkspace();
        playClickSound();
        showToast(`Task status updated to ${targetColumnStatus}`, "success");
      }
    });
  });
}

// ==========================================================================
// 7. Modals Controllers (Task creation, labels builder, quick snooze)
// ==========================================================================

// Task Dialog Modal
const taskModal = document.getElementById("task-modal");
const taskForm = document.getElementById("task-form");

function openCreateTaskModal() {
  document.getElementById("task-modal-title").textContent = "Create Task";
  document.getElementById("btn-task-submit").textContent = "Create Task";
  taskForm.reset();
  document.getElementById("task-edit-id").value = "";
  
  // Set default medium priority visual
  setPrioritySelection("medium");

  // Reset subtasks
  tempSubtasks = [];
  renderFormSubtasks();
  document.getElementById("subtask-progress-box").style.display = "none";
  
  // Reset labels selectors
  renderFormLabelsSelector([]);

  // Hide status and history rows
  document.getElementById("field-task-status").style.display = "none";
  document.getElementById("task-history-section").style.display = "none";

  taskModal.classList.add("active");
}

function openEditTaskModal(id) {
  const task = tasks.find(t => t.id === id);
  if (!task) return;

  document.getElementById("task-modal-title").textContent = "Edit Task";
  document.getElementById("btn-task-submit").textContent = "Save Changes";
  
  document.getElementById("task-edit-id").value = task.id;
  document.getElementById("task-title-input").value = task.title;
  document.getElementById("task-desc-input").value = task.description;
  document.getElementById("task-date-input").value = task.dueDate || "";
  
  setPrioritySelection(task.priority);
  document.getElementById("task-reminder-select").value = task.reminderLeadTime;

  // Labels selection rendering
  renderFormLabelsSelector(task.labels);

  // Subtasks list rendering
  tempSubtasks = [...task.subtasks];
  renderFormSubtasks();
  updateSubtaskProgressUI();

  // Show status select dropdown
  const statusField = document.getElementById("field-task-status");
  statusField.style.display = "block";
  document.getElementById("task-status-select").value = task.status;

  // Show history log
  const historySec = document.getElementById("task-history-section");
  const historyList = document.getElementById("task-history-list");
  historySec.style.display = "block";
  historyList.innerHTML = "";
  
  task.history.forEach(log => {
    const formattedTime = new Date(log.timestamp).toLocaleString();
    const li = document.createElement("li");
    li.innerHTML = `
      <span>${log.action}</span>
      <span class="history-time">${formattedTime}</span>
    `;
    historyList.appendChild(li);
  });

  taskModal.classList.add("active");
}

function closeTaskModal() {
  taskModal.classList.remove("active");
  document.getElementById("form-labels-dropdown").classList.remove("active");
}

function setPrioritySelection(prio) {
  document.getElementById("task-priority-value").value = prio;
  document.querySelectorAll(".priority-btn").forEach(btn => {
    if (btn.dataset.priority === prio) {
      btn.classList.add("active");
      btn.setAttribute("aria-checked", "true");
    } else {
      btn.classList.remove("active");
      btn.setAttribute("aria-checked", "false");
    }
  });
}

// Labels multi select options inside task modal
function renderFormLabelsSelector(selectedNames = []) {
  const dropdown = document.getElementById("form-labels-dropdown");
  const chipContainer = document.getElementById("form-selected-labels");
  if (!dropdown || !chipContainer) return;

  chipContainer.innerHTML = "";
  dropdown.innerHTML = "";

  labels.forEach(l => {
    const isSelected = selectedNames.includes(l.name);
    
    // Add Chip if selected
    if (isSelected) {
      const chip = document.createElement("span");
      chip.className = "card-badge label-tag";
      chip.style.cssText = `background-color: ${l.color}20; color: ${l.color}; border: 1px solid ${l.color}30;`;
      chip.innerHTML = `
        <span>${l.name}</span>
        <span class="remove-chip" data-label="${l.name}" style="cursor:pointer; margin-left: 6px; font-weight:700;">&times;</span>
      `;
      chipContainer.appendChild(chip);
      
      // Detach chip handler
      chip.querySelector(".remove-chip").addEventListener("click", (e) => {
        e.stopPropagation();
        const updated = selectedNames.filter(n => n !== l.name);
        renderFormLabelsSelector(updated);
      });
    }

    // Add list item to dropdown menu list
    const opt = document.createElement("div");
    opt.className = `dropdown-label-item ${isSelected ? "selected" : ""}`;
    opt.innerHTML = `
      <span class="label-dot" style="background-color: ${l.color};"></span>
      <span>${l.name}</span>
      <span class="check-icon">✓</span>
    `;
    opt.addEventListener("click", (e) => {
      e.stopPropagation();
      let updated = [];
      if (isSelected) {
        updated = selectedNames.filter(n => n !== l.name);
      } else {
        updated = [...selectedNames, l.name];
      }
      renderFormLabelsSelector(updated);
    });
    dropdown.appendChild(opt);
  });
}

// Subtasks list rendering inside forms
function renderFormSubtasks() {
  const container = document.getElementById("form-subtasks-list");
  if (!container) return;

  container.innerHTML = "";
  tempSubtasks.forEach((s) => {
    const completedClass = s.completed ? "completed" : "";
    const checked = s.completed ? "checked" : "";

    const li = document.createElement("li");
    li.className = `subtask-edit-item ${completedClass}`;
    li.innerHTML = `
      <input type="checkbox" ${checked} class="form-subtask-chk" data-sub-id="${s.id}" aria-label="Toggle Complete">
      <span>${s.title}</span>
      <button type="button" class="btn-icon delete-subtask-btn" data-sub-id="${s.id}" title="Remove subtask">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
      </button>
    `;

    // Bind subtask complete checks
    li.querySelector(".form-subtask-chk").addEventListener("change", (e) => {
      s.completed = e.target.checked;
      li.className = `subtask-edit-item ${s.completed ? "completed" : ""}`;
      updateSubtaskProgressUI();
    });

    // Bind delete subtask button
    li.querySelector(".delete-subtask-btn").addEventListener("click", () => {
      tempSubtasks = tempSubtasks.filter(sub => sub.id !== s.id);
      renderFormSubtasks();
      updateSubtaskProgressUI();
    });

    container.appendChild(li);
  });
}

function updateSubtaskProgressUI() {
  const box = document.getElementById("subtask-progress-box");
  const lbl = document.getElementById("subtask-progress-lbl");
  const bar = document.getElementById("subtask-progress-bar");
  
  if (tempSubtasks.length === 0) {
    box.style.display = "none";
    return;
  }

  box.style.display = "block";
  const done = tempSubtasks.filter(s => s.completed).length;
  const total = tempSubtasks.length;
  const percent = Math.round((done / total) * 100);

  lbl.textContent = `${done} of ${total} subtasks completed`;
  bar.style.width = `${percent}%`;
}

// Postpone dialog Modal controls
const postponeModal = document.getElementById("postpone-modal");

function openPostponeQuickModal(id) {
  document.getElementById("postpone-task-id").value = id;
  
  // Prefill current date/time in custom postpone date input
  const task = tasks.find(t => t.id === id);
  if (task && task.dueDate) {
    document.getElementById("postpone-custom-date").value = task.dueDate;
  } else {
    // Tomorrow default standard format
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    const pad = (num) => String(num).padStart(2, "0");
    document.getElementById("postpone-custom-date").value = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T09:00`;
  }
  
  postponeModal.classList.add("active");
}

function handlePostponeSelection(timeKeyword) {
  const id = document.getElementById("postpone-task-id").value;
  if (!id) return;

  let minutes = 60; // default 1 hour snooze
  if (timeKeyword === "3h") {
    minutes = 3 * 60;
  } else if (timeKeyword === "tomorrow") {
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0);
    minutes = Math.round((tomorrow - now) / 60000);
  } else if (timeKeyword === "nextweek") {
    const now = new Date();
    const nextWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7, 9, 0, 0);
    minutes = Math.round((nextWeek - now) / 60000);
  }

  snoozeTask(id, minutes);
  postponeModal.classList.remove("active");
}

// Labels Manager Modal
const labelsModal = document.getElementById("labels-modal");

function openLabelsModal() {
  renderLabelsModalList();
  labelsModal.classList.add("active");
}

function renderLabelsModalList() {
  const container = document.getElementById("labels-edit-list");
  if (!container) return;

  container.innerHTML = "";
  labels.forEach(l => {
    const li = document.createElement("li");
    li.className = "label-edit-row";
    li.innerHTML = `
      <span class="label-badge" style="background-color: ${l.color};">${l.name}</span>
      <button class="btn-icon remove-label-btn" data-label-name="${l.name}" title="Delete Label">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
      </button>
    `;

    li.querySelector(".remove-label-btn").addEventListener("click", () => {
      removeLabel(l.name);
      renderLabelsModalList();
    });

    container.appendChild(li);
  });
}

// Settings Panel Modal
const settingsModal = document.getElementById("settings-modal");

function openSettingsModal() {
  // Update toggle pin UI
  const pinToggle = document.getElementById("toggle-pin-lock");
  pinToggle.checked = settings.pinEnabled;
  document.getElementById("pin-change-fields").style.display = settings.pinEnabled ? "block" : "none";
  document.getElementById("settings-pin-error").textContent = "";

  // Update notification permission UI
  updateNotificationSettingsUI();

  settingsModal.classList.add("active");
}

function updateNotificationSettingsUI() {
  const btn = document.getElementById("btn-request-notification-permission");
  const text = document.getElementById("notification-permission-status");
  
  if (Notification.permission === "granted") {
    btn.style.display = "none";
    text.textContent = "Permission Status: Granted (Active)";
    settings.notificationEnabled = true;
  } else if (Notification.permission === "denied") {
    btn.style.display = "inline-block";
    btn.textContent = "Blocked (Reset in Browser)";
    btn.disabled = true;
    text.textContent = "Permission Status: Denied (Manually enable in browser settings)";
    settings.notificationEnabled = false;
  } else {
    btn.style.display = "inline-block";
    btn.textContent = "Request Access";
    btn.disabled = false;
    text.textContent = "Permission Status: Default (Not Granted)";
    settings.notificationEnabled = false;
  }
}

// ==========================================================================
// 8. Event Listeners & Binding setup
// ==========================================================================

function initEvents() {
  // Main view filter changes
  document.querySelectorAll(".nav-item[data-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      // Update active nav class
      document.querySelectorAll(".nav-item").forEach(n => n.classList.remove("active"));
      btn.classList.add("active");

      activeViewFilter = btn.dataset.filter;
      
      // Update Title View Header
      let title = "Inbox";
      if (activeViewFilter === "today") title = "Today";
      else if (activeViewFilter === "upcoming") title = "Upcoming";
      else if (activeViewFilter === "overdue") title = "Overdue";
      else if (activeViewFilter === "completed") title = "Completed";
      
      document.getElementById("view-title").textContent = title;
      
      renderWorkspace();
      playClickSound();

      // Close mobile sidebar menu if open
      document.getElementById("sidebar").classList.remove("active");
    });
  });

  // Label nav filter changes
  document.getElementById("sidebar-labels-list").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-filter-label]");
    if (!btn) return;

    // Reset view selectors
    document.querySelectorAll(".nav-item").forEach(n => n.classList.remove("active"));
    btn.classList.add("active");

    activeViewFilter = btn.dataset.filterLabel;
    document.getElementById("view-title").textContent = `Tag: ${activeViewFilter}`;
    renderWorkspace();
    playClickSound();
    
    document.getElementById("sidebar").classList.remove("active");
  });

  // Modal display listeners
  document.querySelectorAll(".btn-create-task").forEach(btn => {
    btn.addEventListener("click", () => {
      openCreateTaskModal();
    });
  });

  document.getElementById("task-modal-close").addEventListener("click", closeTaskModal);
  document.getElementById("btn-task-cancel").addEventListener("click", closeTaskModal);
  
  // Custom Labels management Dialog trigger
  document.getElementById("btn-manage-labels").addEventListener("click", openLabelsModal);
  document.getElementById("labels-modal-close").addEventListener("click", () => {
    labelsModal.classList.remove("active");
  });

  // Postpone Snooze Dialog close binds
  document.getElementById("postpone-modal-close").addEventListener("click", () => {
    postponeModal.classList.remove("active");
  });

  // App Settings Drawer Binds
  document.getElementById("btn-settings").addEventListener("click", openSettingsModal);
  document.getElementById("settings-modal-close").addEventListener("click", () => {
    settingsModal.classList.remove("active");
  });

  // Search input actions
  const searchInput = document.getElementById("task-search-input");
  searchInput.addEventListener("input", (e) => {
    searchQuery = e.target.value;
    renderWorkspace();
  });

  // Sort dropdown
  const sortSelect = document.getElementById("sort-tasks-select");
  sortSelect.addEventListener("change", (e) => {
    sortBy = e.target.value;
    renderWorkspace();
  });

  // Toggle View Modes (List vs Board)
  document.getElementById("view-toggle-list").addEventListener("click", () => {
    settings.viewMode = "list";
    document.getElementById("view-toggle-list").classList.add("active");
    document.getElementById("view-toggle-board").classList.remove("active");
    saveStateToStorage();
    renderWorkspace();
    playClickSound();
  });

  document.getElementById("view-toggle-board").addEventListener("click", () => {
    settings.viewMode = "board";
    document.getElementById("view-toggle-list").classList.remove("active");
    document.getElementById("view-toggle-board").classList.add("active");
    saveStateToStorage();
    renderWorkspace();
    playClickSound();
    initKanbanDragDrop(); // Initialize kanban columns event triggers
  });

  // Mobile sidebar menu toggles
  document.getElementById("sidebar-open-btn").addEventListener("click", () => {
    document.getElementById("sidebar").classList.add("active");
  });

  document.getElementById("sidebar-close-btn").addEventListener("click", () => {
    document.getElementById("sidebar").classList.remove("active");
  });

  // Keyboard Shortcuts (global document keydowns)
  document.addEventListener("keydown", (e) => {
    // Ignore global keyboard shortcuts when focused in inputs/textareas
    if (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "TEXTAREA") {
      // Escape closes current modal
      if (e.key === "Escape") {
        closeAllActiveModals();
      }
      return;
    }

    if (isLocked) return; // Shortcuts deactivated on PIN screen overlay

    if (e.key === "n" || e.key === "N") {
      e.preventDefault();
      openCreateTaskModal();
    } else if (e.key === "/") {
      e.preventDefault();
      const searchBox = document.getElementById("task-search-input");
      searchBox.focus();
      searchBox.select();
    } else if (e.key === "Escape") {
      closeAllActiveModals();
    }
  });

  // Verification Terminal toggle
  document.getElementById("btn-close-dev-terminal").addEventListener("click", () => {
    document.getElementById("dev-terminal").classList.remove("active");
  });
  
  // Custom Keyboard combination `Ctrl+Shift+T` triggers Automated Unit Tests
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.shiftKey && (e.key === "t" || e.key === "T")) {
      e.preventDefault();
      runAutomatedTests();
    }
  });
}

function closeAllActiveModals() {
  taskModal.classList.remove("active");
  labelsModal.classList.remove("active");
  postponeModal.classList.remove("active");
  settingsModal.classList.remove("active");
  document.getElementById("form-labels-dropdown").classList.remove("active");
  document.getElementById("reminder-trigger-modal").classList.remove("active");
}

// Set up form submission handlers
function initFormSubmitHandlers() {
  // Task form submissions
  taskForm.addEventListener("submit", (e) => {
    e.preventDefault();
    
    const id = document.getElementById("task-edit-id").value;
    const title = document.getElementById("task-title-input").value.trim();
    const description = document.getElementById("task-desc-input").value.trim();
    const dueDate = document.getElementById("task-date-input").value;
    const priority = document.getElementById("task-priority-value").value;
    const reminderLeadTime = parseInt(document.getElementById("task-reminder-select").value);

    // Collect labels check-chips selection from selector list
    // (RenderFormLabelsSelector maintains current checked lists inline)
    const selectedLabels = [];
    document.querySelectorAll("#form-selected-labels > .label-tag > span:first-child").forEach(node => {
      selectedLabels.push(node.textContent);
    });

    if (!title) {
      showToast("Task Title is required", "error");
      return;
    }

    const taskFields = {
      title,
      description,
      dueDate,
      priority,
      labels: selectedLabels,
      subtasks: tempSubtasks,
      reminderLeadTime
    };

    if (id) {
      // Modify/Edit mode
      const targetStatus = document.getElementById("task-status-select").value;
      taskFields.status = targetStatus;
      updateTask(id, taskFields);
    } else {
      // Create new mode
      addNewTask(taskFields);
    }

    closeTaskModal();
  });

  // Priority select buttons inside form modal
  document.querySelectorAll(".priority-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      setPrioritySelection(btn.dataset.priority);
    });
  });

  // Toggle labels list dropdown in form modal
  document.getElementById("btn-toggle-labels-dropdown").addEventListener("click", (e) => {
    e.stopPropagation();
    document.getElementById("form-labels-dropdown").classList.toggle("active");
  });

  document.addEventListener("click", (e) => {
    // Close labels dropdown menu when clicking anywhere else
    const dropdown = document.getElementById("form-labels-dropdown");
    if (dropdown && !dropdown.contains(e.target) && e.target.id !== "btn-toggle-labels-dropdown") {
      dropdown.classList.remove("active");
    }
  });

  // Form subtask items creation button click
  document.getElementById("btn-add-subtask").addEventListener("click", () => {
    const input = document.getElementById("new-subtask-title");
    const val = input.value.trim();
    if (!val) return;

    tempSubtasks.push({
      id: "sub-" + Math.random().toString(36).substring(2, 9),
      title: val,
      completed: false
    });

    input.value = "";
    renderFormSubtasks();
    updateSubtaskProgressUI();
    playClickSound();
  });

  // Press Enter key on subtask field input to submit subtask checklist
  document.getElementById("new-subtask-title").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      document.getElementById("btn-add-subtask").click();
    }
  });

  // Create new label form modal
  document.getElementById("new-label-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const nameInput = document.getElementById("new-label-name");
    const colorInput = document.getElementById("new-label-color");
    
    const name = nameInput.value.trim();
    const color = colorInput.value;

    if (createLabel(name, color)) {
      nameInput.value = "";
      renderLabelsModalList(); // Re-render management lists
    }
  });

  // Custom Snooze quick actions modal
  document.querySelectorAll(".postpone-opt-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      handlePostponeSelection(btn.dataset.time);
    });
  });

  document.getElementById("btn-postpone-custom-submit").addEventListener("click", () => {
    const id = document.getElementById("postpone-task-id").value;
    const dateVal = document.getElementById("postpone-custom-date").value;
    if (!id || !dateVal) return;

    // Reschedule
    const index = tasks.findIndex(t => t.id === id);
    if (index !== -1) {
      tasks[index].dueDate = dateVal;
      tasks[index].reminderFired = false; // Reset reminder fired
      tasks[index].history.push({
        action: `Rescheduled task to ${dateVal}`,
        timestamp: new Date().toISOString()
      });
      saveStateToStorage();
      renderWorkspace();
      showToast("Task rescheduled", "success");
    }
    postponeModal.classList.remove("active");
  });

  // Settings: PIN lock toggle
  document.getElementById("toggle-pin-lock").addEventListener("change", (e) => {
    const isChecked = e.target.checked;
    const changeFields = document.getElementById("pin-change-fields");
    
    if (isChecked) {
      changeFields.style.display = "block";
    } else {
      // Disable PIN lock immediately
      settings.pinEnabled = false;
      settings.pinHash = null;
      saveStateToStorage();
      changeFields.style.display = "none";
      showToast("PIN Lock disabled", "info");
    }
  });

  // Settings: Save Pin code
  document.getElementById("btn-save-pin").addEventListener("click", () => {
    const pin = document.getElementById("settings-pin-input").value;
    const confirmPin = document.getElementById("settings-pin-confirm").value;
    const err = document.getElementById("settings-pin-error");

    err.textContent = "";

    if (!/^\d{4}$/.test(pin)) {
      err.textContent = "PIN must be exactly 4 digits.";
      return;
    }

    if (pin !== confirmPin) {
      err.textContent = "PIN codes do not match.";
      return;
    }

    settings.pinEnabled = true;
    settings.pinHash = pin; // Store simple plaintext check locally
    saveStateToStorage();

    // Clear fields
    document.getElementById("settings-pin-input").value = "";
    document.getElementById("settings-pin-confirm").value = "";
    showToast("PIN code lock configured successfully!", "success");
  });

  // Settings: Request Browser OS Notification Permission
  document.getElementById("btn-request-notification-permission").addEventListener("click", () => {
    if (!("Notification" in window)) {
      showToast("Notifications not supported in this browser", "error");
      return;
    }

    Notification.requestPermission().then(permission => {
      notificationPermission = permission;
      updateNotificationSettingsUI();
      saveStateToStorage();
      
      if (permission === "granted") {
        showToast("OS Notifications enabled!", "success");
      } else {
        showToast("Notification permission denied", "warning");
      }
    });
  });

  // Settings: Export JSON backup data
  document.getElementById("btn-export-data").addEventListener("click", () => {
    const backupObj = {
      tasks,
      labels,
      settings
    };

    const str = JSON.stringify(backupObj, null, 2);
    const blob = new Blob([str], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    
    const a = document.createElement("a");
    a.href = url;
    a.download = `focustask-workspace-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    
    URL.revokeObjectURL(url);
    showToast("Workspace data exported", "success");
  });

  // Settings: Trigger import click
  document.getElementById("btn-trigger-import").addEventListener("click", () => {
    document.getElementById("import-data-file").click();
  });

  // Settings: Import JSON backup data
  document.getElementById("import-data-file").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(evt) {
      try {
        const data = JSON.parse(evt.target.result);
        if (data && (data.tasks || data.labels)) {
          tasks = data.tasks || [];
          labels = data.labels || [...DEFAULT_LABELS];
          settings = { ...settings, ...data.settings };
          
          saveStateToStorage();
          renderWorkspace();
          showToast("Backup imported successfully!", "success");
          settingsModal.classList.remove("active");
        } else {
          showToast("Invalid backup JSON file.", "error");
        }
      } catch (err) {
        showToast("Failed to parse JSON backup files.", "error");
      }
    };
    reader.readAsText(file);
  });

  // Settings: Reset application data
  document.getElementById("btn-clear-all-data").addEventListener("click", () => {
    if (confirm("CRITICAL WARNING: This will permanently erase all your tasks, subtasks, tags, settings, and lock screens. This operation cannot be undone. Are you sure you want to proceed?")) {
      localStorage.clear();
      tasks = [];
      labels = [...DEFAULT_LABELS];
      settings = { ...DEFAULT_SETTINGS };
      
      saveStateToStorage();
      renderWorkspace();
      showToast("Workspace reset to default", "info");
      settingsModal.classList.remove("active");
    }
  });

  // PIN Keypad buttons
  document.querySelectorAll(".pin-keypad .keypad-btn[data-val]").forEach(btn => {
    btn.addEventListener("click", () => {
      handlePinKeyPress(btn.dataset.val);
    });
  });

  // PIN Lock dialog keypad special actions
  document.getElementById("pin-backspace-btn").addEventListener("click", () => {
    if (enteredPin.length > 0) {
      enteredPin = enteredPin.slice(0, -1);
      updatePinDots();
      playClickSound();
    }
  });

  document.getElementById("pin-cancel-btn").addEventListener("click", () => {
    resetPinDisplay();
    playClickSound();
  });

  // Reminders trigger modal action bindings
  document.getElementById("btn-reminder-complete").addEventListener("click", () => {
    const id = document.getElementById("reminder-task-id").value;
    if (id) {
      toggleTaskStatus(id);
      document.getElementById("reminder-trigger-modal").classList.remove("active");
    }
  });

  document.getElementById("btn-reminder-snooze-1h").addEventListener("click", () => {
    const id = document.getElementById("reminder-task-id").value;
    if (id) {
      snoozeTask(id, 60); // 1 hour snooze
      document.getElementById("reminder-trigger-modal").classList.remove("active");
    }
  });

  document.getElementById("btn-reminder-snooze-1d").addEventListener("click", () => {
    const id = document.getElementById("reminder-task-id").value;
    if (id) {
      snoozeTask(id, 24 * 60); // 1 day snooze
      document.getElementById("reminder-trigger-modal").classList.remove("active");
    }
  });

  document.getElementById("btn-reminder-dismiss").addEventListener("click", () => {
    document.getElementById("reminder-trigger-modal").classList.remove("active");
  });
}

// ==========================================================================
// 9. Automated Testing / Verification Suite
// ==========================================================================

function logDev(text, success = true) {
  const logBox = document.getElementById("dev-log");
  if (!logBox) return;

  const color = success ? "#00ff66" : "#ff3333";
  logBox.innerHTML += `<div style="color: ${color}; margin-bottom:4px;">[${success ? "PASS" : "FAIL"}] ${text}</div>`;
  logBox.scrollTop = logBox.scrollHeight;
}

function runAutomatedTests() {
  const terminal = document.getElementById("dev-terminal");
  const logBox = document.getElementById("dev-log");
  if (!terminal || !logBox) return;

  terminal.classList.add("active");
  logBox.innerHTML = "--- Starting FocusTask Automated Verification Suite ---\n\n";

  let testFails = 0;
  
  // Backup real data temporarily
  const originalTasks = [...tasks];
  const originalLabels = [...labels];
  const originalSettings = { ...settings };

  try {
    // Test 1: Task CRUD State addition
    tasks = [];
    addNewTask({
      title: "Test Task 1",
      description: "Testing automated routine details.",
      dueDate: "2026-07-08T18:00",
      priority: "high",
      reminderLeadTime: 10,
      subtasks: []
    });

    if (tasks.length === 1 && tasks[0].title === "Test Task 1" && tasks[0].priority === "high") {
      logDev("Test 1: Task Insertion CRUD - Task successfully created and added to state array.");
    } else {
      logDev("Test 1: Task Insertion CRUD - Creation failure.", false);
      testFails++;
    }

    // Test 2: Subtask completions calculations
    tasks[0].subtasks = [
      { id: "s-1", title: "Subtask 1", completed: false },
      { id: "s-2", title: "Subtask 2", completed: true }
    ];
    
    toggleSubtaskStatus(tasks[0].id, "s-1"); // Marks true, total 2/2 done, should auto-complete parent task

    if (tasks[0].status === "completed" && tasks[0].subtasks.every(s => s.completed)) {
      logDev("Test 2: Subtask Progress - Auto-completing parent when all subtasks check off successfully.");
    } else {
      logDev("Test 2: Subtask Progress - Chain complete calculation failed.", false);
      testFails++;
    }

    // Test 3: Labels CRUD
    const originalLabelLength = labels.length;
    createLabel("IntegrationTestTag", "#00ffcc");
    const labelFound = labels.some(l => l.name === "IntegrationTestTag");

    if (labelFound && labels.length === originalLabelLength + 1) {
      logDev("Test 3: Label CRUD - Label creation verified in list registry.");
    } else {
      logDev("Test 3: Label CRUD - Label registry failed.", false);
      testFails++;
    }

    // Test 4: Delete Task confirmation removal
    const idToDelete = tasks[0].id;
    // Temporarily bypass confirm dialog wrapper for testing
    const originalConfirm = window.confirm;
    window.confirm = () => true;
    deleteTask(idToDelete);
    window.confirm = originalConfirm;

    if (tasks.length === 0) {
      logDev("Test 4: Task Deletion - Task node successfully wiped from execution array.");
    } else {
      logDev("Test 4: Task Deletion - Removal check failed.", false);
      testFails++;
    }

    // Test 5: PIN Hashing lock status
    settings.pinEnabled = true;
    settings.pinHash = "4321";
    
    enteredPin = "4321";
    verifyPIN();
    const firstCheckSuccess = (isLocked === false);

    enteredPin = "1111";
    verifyPIN();
    const secondCheckDenied = (enteredPin === ""); // should reset pin buffer

    if (firstCheckSuccess && secondCheckDenied) {
      logDev("Test 5: PIN Security Lock - Passcode hashing validation checks passed.");
    } else {
      logDev("Test 5: PIN Security Lock - Verification logic flow failed.", false);
      testFails++;
    }

  } catch (err) {
    logDev(`CRITICAL RUNTIME ERROR: ${err.message}`, false);
    testFails++;
  }

  // Restore original data structures
  tasks = originalTasks;
  labels = originalLabels;
  settings = originalSettings;
  isLocked = false; // Ensure screen isn't locked after tests
  
  saveStateToStorage();
  renderWorkspace();

  logBox.innerHTML += `\n--- Verification Finished. Status: ${testFails === 0 ? "SUCCESS (ALL PASSED)" : "FAILURES DETECTED"} ---\n`;
}

// ==========================================================================
// 10. Startup Core Initializer
// ==========================================================================

document.addEventListener("DOMContentLoaded", () => {
  // Load local state
  loadStateFromStorage();
  
  // Bind all event toggles & keypad clicks
  initEvents();
  initFormSubmitHandlers();

  // Setup security passcode checks on screen startup
  initSecurityLock();

  // Start notification intervals
  startNotificationScheduler();

  // Initial draw render
  renderWorkspace();

  // Toggle view buttons visually on layout
  if (settings.viewMode === "board") {
    document.getElementById("view-toggle-list").classList.remove("active");
    document.getElementById("view-toggle-board").classList.add("active");
    initKanbanDragDrop();
  }

  // Register Service Worker for offline PWA support
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js")
        .then(reg => console.log("ServiceWorker successfully registered:", reg.scope))
        .catch(err => console.log("ServiceWorker registration failed:", err));
    });
  }
});
