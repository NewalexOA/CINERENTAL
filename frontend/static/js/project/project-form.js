/**
 * Project form management functionality
 */

import { api } from '../utils/api.js';
import { showToast, DATERANGEPICKER_LOCALE_WITH_TIME } from '../utils/common.js';
import { withLoading } from './project-utils.js';
import { updateProjectData } from './project-details.js';

// Local state to avoid stale client list overwriting the latest select content
const clientSelectState = {
    requestId: 0,
    lastSuccessful: []
};

/**
 * Initialize edit project modal
 */
export function initializeEditProjectModal() {
    // Initialize client selection with Select2
    const clientSelect = document.getElementById('edit-project-client');
    const hiddenClientIdInput = document.getElementById('project-client-id');
    const clientNameDisplay = document.getElementById('project-client-display');

    if (clientSelect) {
        // Initialize Select2 for client dropdown with remote search (no reliance on paginated preload)
        $(clientSelect).select2({
            placeholder: 'Выберите клиента',
            allowClear: true,
            dropdownParent: $('#editProjectModal'),
            minimumInputLength: 0,
            ajax: {
                delay: 250,
                transport: (params, success, failure) => {
                    const term = params?.data?.term || '';
                    const requestId = ++clientSelectState.requestId;
                    const searchParams = term ? { query: term } : {};

                    api.get('/clients/', searchParams)
                        .then((clients) => {
                            if (requestId !== clientSelectState.requestId) {
                                return;
                            }

                            clientSelectState.lastSuccessful = Array.isArray(clients) ? clients : [];
                            success(clients);
                        })
                        .catch((err) => {
                            if (requestId !== clientSelectState.requestId) {
                                return;
                            }

                            // Fallback to cached list if available
                            if (clientSelectState.lastSuccessful.length) {
                                success(clientSelectState.lastSuccessful);
                            } else {
                                failure(err);
                            }
                        });
                },
                processResults: (clients) => ({
                    results: (clients || []).map(client => ({
                        id: client.id,
                        text: client.name
                    }))
                })
            }
        });

        // Preselect current project client if available
        const initialClientId = clientSelect.dataset.clientId || hiddenClientIdInput?.value;
        const initialClientName = clientSelect.dataset.clientName
            || window.projectData?.client_name
            || (clientNameDisplay ? clientNameDisplay.textContent.trim() : undefined);
        if (initialClientId) {
            ensureInitialClientOption(clientSelect, initialClientId, initialClientName);
        }
    }

    // Initialize project date range picker
    const dateInput = document.getElementById('edit-project-dates');

    if (dateInput) {
        // Get raw dates from data attributes
        const rawStartDate = dateInput.dataset.startDate;
        const rawEndDate = dateInput.dataset.endDate;

        let initialStartDate, initialEndDate;

        // Parse dates directly from ISO strings if available
        if (rawStartDate && rawEndDate) {
            initialStartDate = moment(rawStartDate);
            initialEndDate = moment(rawEndDate);

            console.log('Initializing edit project daterangepicker with dates from data attributes:', {
                start: initialStartDate.format('DD.MM.YYYY HH:mm'),
                end: initialEndDate.format('DD.MM.YYYY HH:mm')
            });
        } else {
            // Fallback: parse from current value
            const initialValue = $(dateInput).val();
            if (initialValue && initialValue.includes(' - ')) {
                const dateParts = initialValue.split(' - ');

                // Try to parse with time first (DD.MM.YYYY HH:mm)
                initialStartDate = moment(dateParts[0], 'DD.MM.YYYY HH:mm', true);
                initialEndDate = moment(dateParts[1], 'DD.MM.YYYY HH:mm', true);

                // If parsing with time fails, try without time
                if (!initialStartDate.isValid()) {
                    initialStartDate = moment(dateParts[0], 'DD.MM.YYYY', true);
                }
                if (!initialEndDate.isValid()) {
                    initialEndDate = moment(dateParts[1], 'DD.MM.YYYY', true);
                }

                console.log('Parsed dates from input value:', {
                    start: initialStartDate.format('DD.MM.YYYY HH:mm'),
                    end: initialEndDate.format('DD.MM.YYYY HH:mm'),
                    valid: initialStartDate.isValid() && initialEndDate.isValid()
                });
            }
        }

        const options = {
            timePicker: true,
            timePicker24Hour: true,
            timePickerIncrement: 1,
            showDropdowns: true,
            autoUpdateInput: false,
            locale: DATERANGEPICKER_LOCALE_WITH_TIME,
            minSpan: {
                days: 1
            }
        };

        // Add initial dates if they exist and are valid
        if (initialStartDate && initialStartDate.isValid() &&
            initialEndDate && initialEndDate.isValid()) {
            options.startDate = initialStartDate;
            options.endDate = initialEndDate;
        } else {
            // Use default times if we have no existing data
            options.startDate = moment().hour(0).minute(0);
            options.endDate = moment().hour(23).minute(59);
        }

        $(dateInput).daterangepicker(options);

        // Add custom time validation for specific minute values: 00, 15, 30, 45, 59
        $(dateInput).on('show.daterangepicker', function(ev, picker) {
            let observer = null;

            const setupCustomMinutes = (container) => {
                const $minuteInputs = container.find('.minuteselect');

                $minuteInputs.each(function() {
                    const $select = $(this);
                    const currentValue = $select.val();

                    // Check if we've already customized this select
                    if ($select.data('customized')) return;

                    // Clear all options and add only allowed ones
                    $select.empty();
                    const allowedMinutes = ['00', '15', '30', '45', '59'];

                    allowedMinutes.forEach(minute => {
                        const option = $('<option></option>').attr('value', minute).text(minute);
                        $select.append(option);
                    });

                    // Set current value if it's allowed, otherwise default to 00
                    if (allowedMinutes.includes(currentValue)) {
                        $select.val(currentValue);
                    } else {
                        // Find closest allowed value
                        const currentMinute = parseInt(currentValue);
                        let closestMinute = '00';

                        if (currentMinute >= 52) {
                            closestMinute = '59';
                        } else if (currentMinute >= 37) {
                            closestMinute = '45';
                        } else if (currentMinute >= 22) {
                            closestMinute = '30';
                        } else if (currentMinute >= 7) {
                            closestMinute = '15';
                        }

                        $select.val(closestMinute);
                    }

                    // Mark as customized
                    $select.data('customized', true);
                });
            };

            // Hook into the time picker inputs after they're rendered
            setTimeout(() => {
                const container = picker.container;
                setupCustomMinutes(container);

                // Set up mutation observer to watch for DOM changes
                if (observer) observer.disconnect();

                observer = new MutationObserver((mutations) => {
                    let shouldUpdate = false;
                    mutations.forEach((mutation) => {
                        // Check if minute selects were added or modified
                        if (mutation.type === 'childList') {
                            mutation.addedNodes.forEach((node) => {
                                if (node.nodeType === 1) { // Element node
                                    if ($(node).hasClass('minuteselect') || $(node).find('.minuteselect').length > 0) {
                                        shouldUpdate = true;
                                    }
                                }
                            });
                        }
                    });

                    if (shouldUpdate) {
                        setTimeout(() => setupCustomMinutes(container), 10);
                    }
                });

                // Start observing the container for changes
                observer.observe(container[0], {
                    childList: true,
                    subtree: true
                });
            }, 100);

            $(dateInput).on('hide.daterangepicker', function() {
                if (observer) {
                    observer.disconnect();
                    observer = null;
                }
            });
        });

        // Handle apply event when dates are selected
        $(dateInput).on('apply.daterangepicker', function(ev, picker) {
            $(this).val(picker.startDate.format('DD.MM.YYYY HH:mm') + ' - ' + picker.endDate.format('DD.MM.YYYY HH:mm'));
        });

        // Handle cancel event when date selection is cleared
        $(dateInput).on('cancel.daterangepicker', function(ev, picker) {
            $(this).val('');
        });
    }

    // Initialize save button handler
    const updateProjectBtn = document.getElementById('updateProject');
    if (updateProjectBtn) {
        updateProjectBtn.addEventListener('click', () => {
            const projectId = document.getElementById('project-id').value;
            saveProjectChanges(projectId, window.projectData);
        });
    }

    // Fix for aria-hidden issue in Bootstrap modals
    // When modal is about to hide, blur any focused element to prevent accessibility errors
    const editModal = document.getElementById('editProjectModal');
    if (editModal) {
        editModal.addEventListener('hide.bs.modal', () => {
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
        });
    }
}

/**
 * Load clients for select dropdown
 * @param {HTMLElement} selectElement - Select element to populate
 */
function ensureInitialClientOption(selectElement, clientId, clientName) {
    if (!clientId) return;

    let option = selectElement.querySelector(`option[value="${clientId}"]`);
    if (!option) {
        option = new Option(clientName || `Client #${clientId}`, clientId, true, true);
        selectElement.appendChild(option);
    } else {
        option.selected = true;
    }

    $(selectElement).trigger('change');
}

/**
 * Fill edit project form
 * @param {Object} project - Project data
 */
export function fillEditProjectForm(project) {
    console.log('Filling project form with data:', project);

    // Fill form fields
    const nameInput = document.getElementById('edit-project-name');
    const clientSelect = document.getElementById('edit-project-client');
    const descriptionInput = document.getElementById('edit-project-description');

    if (nameInput) nameInput.value = project.name || '';

    if (clientSelect) {
        // Set client ID attribute if Select2 not initialized yet
        clientSelect.dataset.clientId = project.client_id;

        // Ensure option exists and is selected (works for both initialized and non-initialized select2)
        ensureInitialClientOption(clientSelect, project.client_id, project.client_name);
    }

    if (descriptionInput) descriptionInput.value = project.description || '';
}

/**
 * Save project changes
 * @param {string} projectId - Project ID
 * @param {Object} projectData - Project data state
 */
export async function saveProjectChanges(projectId, projectData) {
    // Get form data
    const nameInput = document.getElementById('edit-project-name');
    const clientSelect = document.getElementById('edit-project-client');
    const datesInput = document.getElementById('edit-project-dates');
    const descriptionInput = document.getElementById('edit-project-description');

    // Validation
    if (!nameInput || !nameInput.value.trim()) {
        showToast('Введите название проекта', 'danger');
        return;
    }

    if (!clientSelect || !clientSelect.value) {
        showToast('Выберите клиента', 'danger');
        return;
    }

    // Get dates from period input; empty input means planned dates are null
    let startDate = null;
    let endDate = null;

    if (datesInput && datesInput.value && $(datesInput).data('daterangepicker')) {
        const picker = $(datesInput).data('daterangepicker');
        // Format dates with local timezone offset
        startDate = picker.startDate.format('YYYY-MM-DDTHH:mm:ss') + getTimezoneOffset();
        endDate = picker.endDate.format('YYYY-MM-DDTHH:mm:ss') + getTimezoneOffset();
    } else if (datesInput && datesInput.value) {
        // Fallback to parsing input value with time support
        const dateParts = datesInput.value.split(' - ');
        if (dateParts.length === 2) {
            // Try to parse with time first
            let startMoment = moment(dateParts[0], 'DD.MM.YYYY HH:mm', true);
            let endMoment = moment(dateParts[1], 'DD.MM.YYYY HH:mm', true);

            // If parsing with time fails, try without time and add default hours
            if (!startMoment.isValid()) {
                startMoment = moment(dateParts[0], 'DD.MM.YYYY', true).hour(0).minute(0);
            }
            if (!endMoment.isValid()) {
                endMoment = moment(dateParts[1], 'DD.MM.YYYY', true).hour(23).minute(59);
            }

            startDate = startMoment.format('YYYY-MM-DDTHH:mm:ss') + getTimezoneOffset();
            endDate = endMoment.format('YYYY-MM-DDTHH:mm:ss') + getTimezoneOffset();
        }
    }

    // Check if we have valid dates (both present or both empty)
    if ((startDate && !endDate) || (!startDate && endDate)) {
        showToast('Укажите обе даты периода или очистите период', 'danger');
        return;
    }

    const formData = {
        name: nameInput.value.trim(),
        client_id: clientSelect.value,
        start_date: startDate,
        end_date: endDate,
        description: descriptionInput ? descriptionInput.value : null
    };

    try {
        await withLoading(async () => {
            await api.patch(`/projects/${projectId}`, formData);

            // Project dates change never cascades onto shipment positions.
            const freshProjectData = await api.get(`/projects/${projectId}`);
            updateProjectData(freshProjectData);

            $('#editProjectModal').modal('hide');
            showToast('Проект обновлен', 'success');
        });
    } catch (error) {
        console.error('Error updating project:', error);
        showToast('Ошибка при обновлении проекта', 'danger');
    }
}

/**
 * Get timezone offset in ISO format (+03:00)
 * @returns {string} - Timezone offset
 */
function getTimezoneOffset() {
    const offset = new Date().getTimezoneOffset();
    const sign = offset <= 0 ? '+' : '-';
    const absOffset = Math.abs(offset);
    const hours = Math.floor(absOffset / 60).toString().padStart(2, '0');
    const minutes = (absOffset % 60).toString().padStart(2, '0');
    return `${sign}${hours}:${minutes}`;
}
