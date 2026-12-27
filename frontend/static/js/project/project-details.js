/**
 * Project details management functionality
 */

import { api } from '../utils/api.js';
import { showToast, formatDate, formatDateTime } from '../utils/common.js';
import { renderEquipmentSection } from './equipment/ui.js';
import {
    initializeEditProjectModal,
    fillEditProjectForm,
    saveProjectChanges
} from './project-form.js';
import {
    getStatusText,
    updateStatusButtons,
    withLoading
} from './project-utils.js';
import { updateProjectStatus, deleteProject } from './project-actions.js';
import { initPaymentStatusChanger } from './payment-status.js';
import { getStatusBadgeClass, getStatusName } from '../projects-common.js';

// Project data state
export let projectData = {};

/**
 * Update project data
 * @param {Object} newData - New project data
 */
export function updateProjectData(newData) {
    // PATCH /projects/{id} returns ProjectResponse without shipments/bookings;
    // keep the last known collections so the completion lock and equipment
    // UI stay consistent until the next full reload.
    const mergedData = { ...newData };
    if (!Array.isArray(mergedData.shipments) && Array.isArray(projectData.shipments)) {
        mergedData.shipments = projectData.shipments;
    }
    if (!Array.isArray(mergedData.bookings) && Array.isArray(projectData.bookings)) {
        mergedData.bookings = projectData.bookings;
    }
    projectData = mergedData;
    // Make project data globally available
    window.projectData = projectData;
    renderProjectDetails(projectData);

    // Trigger equipment dates column visibility update
    if (window.toggleEquipmentDatesColumn) {
        window.toggleEquipmentDatesColumn();
    }
}

/**
 * Initialize project details
 * @param {string} projectId - Project ID
 */
export function initializeProjectDetails(projectId) {
    if (!projectId) {
        showToast('Идентификатор проекта не найден', 'danger');
        return;
    }

    // Load project data
    loadProjectData(projectId);

    // Add event listeners for action buttons
    initializeEventListeners(projectId);

    // Initialize edit project modal
    initializeEditProjectModal();

    // Initialize payment status changer
    initPaymentStatusChanger(projectId, (newStatus) => {
        // Update project data when payment status changes
        if (projectData) {
            projectData.payment_status = newStatus;
            window.projectData = projectData;
        }
    });
}

/**
 * Load project data from API
 * @param {string} projectId - Project ID
 */
async function loadProjectData(projectId) {
    try {
        await withLoading(async () => {
            // Get project details
            projectData = await api.get(`/projects/${projectId}`);

            // Check if bookings exist in the API response under different possible names
            if (projectData.bookings && Array.isArray(projectData.bookings)) {
                // Bookings already in project response
            } else if (projectData.reservations && Array.isArray(projectData.reservations)) {
                projectData.bookings = projectData.reservations;
            } else if (projectData.equipment && Array.isArray(projectData.equipment)) {
                projectData.bookings = projectData.equipment;
            } else {
                // Get project bookings separately
                try {
                    const bookingsResponse = await api.get(`/projects/${projectId}/bookings`);

                    // Handle both array response and paginated response
                    projectData.bookings = Array.isArray(bookingsResponse)
                        ? bookingsResponse
                        : (bookingsResponse.items || []);

                    // create empty array if API returns empty array or null
                    if (!projectData.bookings) {
                        projectData.bookings = [];
                    }
                } catch (bookingError) {
                    console.error('Error loading project bookings:', bookingError);
                    projectData.bookings = [];
                }
            }

            // Render project details
            renderProjectDetails(projectData);

            // Make project data globally available
            window.projectData = projectData;
        });
    } catch (error) {
        console.error('Error loading project data:', error);
        showToast('Ошибка загрузки данных проекта', 'danger');
    }
}

/**
 * Initialize event listeners
 * @param {string} projectId - Project ID
 */
function initializeEventListeners(projectId) {
    // Status update buttons
    document.querySelectorAll('[data-status]').forEach(btn => {
        btn.addEventListener('click', () => updateProjectStatus(projectId, btn.dataset.status));
    });

    // Edit project button
    document.getElementById('editProjectBtn')?.addEventListener('click', () => {
        const editModal = document.getElementById('editProjectModal');
        if (editModal) {
            // Fill form and then show modal
            fillEditProjectForm(projectData);
            new bootstrap.Modal(editModal).show();
        }
    });

    // Save project button
    document.getElementById('saveProjectBtn')?.addEventListener('click', () => saveProjectChanges(projectId, projectData));

    // Delete project button
    document.getElementById('deleteProject')?.addEventListener('click', () => deleteProject(projectId));

    // Status form submit
    const statusForm = document.getElementById('statusForm');
    if (statusForm) {
        statusForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const statusSelect = document.getElementById('projectStatus');
            if (statusSelect) {
                const status = statusSelect.value;
                await updateProjectStatus(projectId, status);
            }
        });
    }

    // Notes form submit
    const notesForm = document.getElementById('notesForm');
    if (notesForm) {
        notesForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const notesField = document.getElementById('notes');
            if (notesField) {
                try {
                    const updatedProject = await api.patch(`/projects/${projectId}`, {
                        notes: notesField.value
                    });
                    updateProjectData(updatedProject);
                    showToast('Заметки сохранены', 'success');
                } catch (error) {
                    console.error('Error saving notes:', error);
                    showToast('Ошибка при сохранении заметок', 'danger');
                }
            }
        });
    }
}

/**
 * Render project details
 * @param {Object} project - Project data
 */
export function renderProjectDetails(project) {
    // Update project info with null checks
    const projectName = document.getElementById('projectName');
    if (projectName) projectName.textContent = project.name;

    // Update main project display elements
    const projectNameDisplay = document.getElementById('project-name-display');
    if (projectNameDisplay) projectNameDisplay.textContent = project.name;

    const projectClientDisplay = document.getElementById('project-client-display');
    if (projectClientDisplay) {
        if (project.client_id && project.client_name) {
            projectClientDisplay.innerHTML = `<a href="/clients/${project.client_id}" class="text-decoration-none text-muted client-link">${project.client_name}</a>`;
        } else {
            projectClientDisplay.textContent = 'Не указан';
        }
    }

    const projectDescriptionDisplay = document.getElementById('project-description-display');
    if (projectDescriptionDisplay) projectDescriptionDisplay.textContent = project.description || '';

    const projectClient = document.getElementById('projectClient');
    if (projectClient) projectClient.textContent = project.client_name || 'Не указан';

    const formatPeriod = (start, end) => {
        if (!start && !end) return '—';
        const formatOne = (value) => (value ? formatDateTime(value) : '—');
        return `${formatOne(start)} – ${formatOne(end)}`;
    };
    const projectPeriodText = formatPeriod(project.start_date, project.end_date);

    const projectDates = document.getElementById('projectDates');
    if (projectDates) projectDates.textContent = projectPeriodText;

    // Update project dates display in the main project card
    const projectDatesDisplay = document.getElementById('project-dates-display');
    if (projectDatesDisplay) projectDatesDisplay.textContent = projectPeriodText;

    const projectStatusBadge = document.getElementById('project-status-badge');
    if (projectStatusBadge) {
        projectStatusBadge.className = `badge ${getStatusBadgeClass(project.status)} fs-6`;
        projectStatusBadge.textContent = getStatusName(project.status);
    }

    const projectStatusHidden = document.getElementById('project-status');
    if (projectStatusHidden) {
        projectStatusHidden.value = project.status || '';
    }

    const projectStatus = document.getElementById('projectStatus');
    if (projectStatus) {
        if (projectStatus.tagName === 'SELECT') {
            const option = projectStatus.querySelector(`option[value="${project.status}"]`);
            if (option) {
                option.selected = true;
            }
            const completedOption = projectStatus.querySelector('option[value="COMPLETED"]');
            // A PATCH response (ProjectResponse) has no shipments: keep the
            // option state rendered from the last full project response.
            if (completedOption && Array.isArray(project.shipments)) {
                const hasUnfinishedShipments = project.shipments.some((shipment) =>
                    !shipment.deleted_at &&
                    ['BOOKED', 'ACTIVE', 'OVERDUE'].includes(
                        String(shipment.status || '').toUpperCase()
                    )
                );
                const completionBlocked =
                    hasUnfinishedShipments && project.status !== 'COMPLETED';
                completedOption.disabled = completionBlocked;
                completedOption.title = completionBlocked
                    ? 'Нельзя завершить проект: есть незавершённые отгрузки'
                    : '';
                completedOption.textContent = completionBlocked
                    ? 'Завершен — есть незавершённые отгрузки'
                    : 'Завершен';
            }
        } else {
            projectStatus.textContent = getStatusText(project.status);
        }
    }

    const notesField = document.getElementById('notes');
    if (notesField) {
        notesField.value = project.notes || '';
    }

    const projectCreated = document.getElementById('projectCreated');
    if (projectCreated) projectCreated.textContent = formatDateTime(project.created_at);

    const projectUpdated = document.getElementById('projectUpdated');
    if (projectUpdated) projectUpdated.textContent = formatDateTime(project.updated_at);

    // Update hidden fields with project dates (keep ISO format for JavaScript processing)
    const shipments = Array.isArray(project.shipments) ? project.shipments : [];
    const firstShipment = shipments.find(
        (shipment) => shipment.number === 1 && !shipment.deleted_at
    );

    // The booking-period pickers default to the first shipment's dates when
    // planned project dates are absent.
    const pickerStart = firstShipment?.start_date || project.start_date || '';
    const pickerEnd = firstShipment?.end_date || project.end_date || '';
    const projectStartDateField = document.getElementById('project-start-date');
    const projectEndDateField = document.getElementById('project-end-date');

    if (projectStartDateField) {
        projectStartDateField.value = pickerStart; // Keep ISO format
    }

    if (projectEndDateField) {
        projectEndDateField.value = pickerEnd; // Keep ISO format
    }

    // «Добавить» is available only when the project has a shipment
    const hasShipment = Boolean(firstShipment);
    const addEquipmentBtn = document.getElementById('addEquipmentBtn');
    if (addEquipmentBtn) {
        addEquipmentBtn.disabled = !hasShipment;
        addEquipmentBtn.title = hasShipment ? '' : 'Создайте отгрузку';
        const hint = document.getElementById('createShipmentHint');
        if (hint) {
            hint.classList.toggle('d-none', hasShipment);
        }
    }

    // Update status buttons
    updateStatusButtons(project.status);

    // Render equipment section
    renderEquipmentSection(project);
}
