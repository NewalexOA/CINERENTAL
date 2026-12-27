/**
 * Cart operations - equipment addition logic
 */

import { api } from '../../utils/api.js';
import { showToast } from '../../utils/common.js';
import { getProjectIdFromUrl, refreshProjectData } from '../project-utils.js';

/**
 * Add equipment to project
 * @param {Object} bookingData - Booking data
 */
export async function addEquipmentToProject(bookingData) {
    try {
        console.log('Adding equipment to project:', bookingData);

        if (!bookingData.equipment_id) {
            throw new Error('ID оборудования обязательно для заполнения');
        }

        const projectId = getProjectIdFromUrl();
        if (!projectId) {
            throw new Error('ID проекта не найден');
        }

        const clientId = window.projectData?.client_id;
        if (!clientId) {
            throw new Error('ID клиента не найден в данных проекта');
        }

        const shipment = getFirstShipment();
        if (!shipment) {
            throw new Error('Создайте отгрузку');
        }

        const startDate = bookingData.start_date || getCurrentProjectStartDate(shipment);
        const endDate = bookingData.end_date || getCurrentProjectEndDate(shipment);
        const quantityToAdd = parseInt(bookingData.quantity) || 1;

        // Validate dates
        const startDateObj = new Date(startDate);
        const endDateObj = new Date(endDate);

        if (startDateObj >= endDateObj) {
            throw new Error('Дата окончания должна быть позже даты начала');
        }

        // Get equipment info to check if it's unique
        const equipmentInfo = await api.get(`/equipment/${bookingData.equipment_id}`);
        const isUniqueEquipment = equipmentInfo.serial_number !== null && equipmentInfo.serial_number !== '';

        if (isUniqueEquipment) {
            return await handleUniqueEquipment(bookingData, equipmentInfo, startDate, endDate, quantityToAdd, projectId, clientId, shipment);
        } else {
            return await handleNonUniqueEquipment(bookingData, equipmentInfo, startDate, endDate, quantityToAdd, projectId, clientId, shipment);
        }

    } catch (error) {
        console.error('Error adding equipment to project:', error);

        let errorMessage = 'Произошла ошибка при добавлении оборудования';

        if (error.message) {
            errorMessage = error.message;
        } else if (error.response?.data?.detail) {
            if (Array.isArray(error.response.data.detail)) {
                errorMessage = error.response.data.detail
                    .map(err => `${err.loc ? err.loc.join(' -> ') : 'поле'}: ${err.msg}`)
                    .join('; ');
            } else {
                errorMessage = error.response.data.detail;
            }
        }

        if (!bookingData._skipRefresh) {
            showToast(errorMessage, 'danger');
        }

        return {
            success: false,
            error: errorMessage,
            originalError: error
        };
    }
}

/**
 * Handle unique equipment (with serial number)
 */
async function handleUniqueEquipment(bookingData, equipmentInfo, startDate, endDate, quantityToAdd, projectId, clientId, shipment) {
    console.log('Checking unique equipment availability:', equipmentInfo.name);

    // Check availability for unique equipment
    const availabilityResponse = await api.get(
        `/equipment/${bookingData.equipment_id}/availability?start_date=${startDate}&end_date=${endDate}`
    );

    if (!availabilityResponse.is_available) {
        const conflictInfo = availabilityResponse.conflicts
            .map(conflict => `${conflict.start_date} - ${conflict.end_date} (Проект: ${conflict.project_name || 'N/A'})`)
            .join('; ');

        const errorMessage = `Оборудование "${equipmentInfo.name}" недоступно на указанные даты. Конфликты: ${conflictInfo}`;
        console.warn(errorMessage);

        return {
            success: false,
            error: errorMessage,
            conflicts: availabilityResponse.conflicts
        };
    }

    console.log('Creating new booking for unique equipment:', equipmentInfo.name);
    return await createNewBooking(bookingData, startDate, endDate, quantityToAdd, projectId, clientId, shipment);
}

/**
 * Handle non-unique equipment (without serial number)
 */
async function handleNonUniqueEquipment(bookingData, equipmentInfo, startDate, endDate, quantityToAdd, projectId, clientId, shipment) {
    // Check for existing booking with same equipment and dates inside the same shipment
    const existingBookings = window.projectData?.bookings || [];
    const existingBooking = existingBookings.find(booking => {
        const sameShipment = !booking.shipment_id || booking.shipment_id === shipment.id;
        const sameEquipment = booking.equipment_id === parseInt(bookingData.equipment_id);
        const sameStartDate = booking.start_date === startDate;
        const sameEndDate = booking.end_date === endDate;

        return sameShipment && sameEquipment && sameStartDate && sameEndDate;
    });

    if (existingBooking) {
        console.log('Increasing quantity for non-unique equipment:', existingBooking.equipment_name);

        const newQuantity = existingBooking.quantity + quantityToAdd;

        const updatedBooking = await api.patch(`/bookings/${existingBooking.id}`, {
            quantity: newQuantity
        });

        const equipmentName = existingBooking.equipment_name || `Оборудование ${bookingData.equipment_id}`;
        console.log(`Quantity for "${equipmentName}" increased to ${newQuantity}`);

        return {
            success: true,
            booking: updatedBooking,
            action: 'quantity_increased',
            message: `Количество оборудования увеличено до ${newQuantity}`
        };
    }

    console.log('Creating new booking for non-unique equipment:', equipmentInfo.name);
    return await createNewBooking(bookingData, startDate, endDate, quantityToAdd, projectId, clientId, shipment);
}

/**
 * Create new booking inside the project's first shipment (one request)
 */
async function createNewBooking(bookingData, startDate, endDate, quantityToAdd, projectId, clientId, shipment) {
    console.log('Creating new booking for equipment:', bookingData.equipment_id);

    const bookingPayload = {
        project_id: parseInt(projectId),
        shipment_id: shipment.id,
        equipment_id: parseInt(bookingData.equipment_id),
        client_id: parseInt(clientId),
        start_date: startDate,
        end_date: endDate,
        quantity: quantityToAdd,
        total_amount: parseFloat(bookingData.total_amount) || 0.0
    };

    const bookingResponse = await api.post('/bookings/', bookingPayload);

    if (!bookingResponse || !bookingResponse.id) {
        throw new Error('Некорректный ответ при создании бронирования');
    }

    const equipmentName = bookingResponse.equipment_name || `Оборудование ${bookingData.equipment_id}`;
    console.log(`Equipment "${equipmentName}" successfully added to project`);

    return {
        success: true,
        booking: bookingResponse,
        action: 'new_booking_created',
        message: 'Оборудование успешно добавлено в проект'
    };
}

/**
 * Add multiple equipment items to project (batch operation)
 * @param {Array} items - Array of cart items
 */
export async function addEquipmentBatchToProject(items) {
    console.log('Starting batch equipment addition:', items.length, 'items');

    showToast(`Добавление ${items.length} позиций в проект...`, 'info');

    let successCount = 0;
    let errorCount = 0;
    const errors = [];

    // Process each item
    for (const item of items) {
        try {
            // Debug: log item processing
            console.log('[DEBUG] Processing cart item:', {
                id: item.id,
                name: item.name,
                use_project_dates: item.use_project_dates,
                custom_start_date: item.custom_start_date,
                custom_end_date: item.custom_end_date,
                start_date: item.start_date,
                end_date: item.end_date
            });

            // Determine dates to use for this item
            let startDate, endDate;

            // Check for custom dates first
            if (item.use_project_dates === false && item.custom_start_date && item.custom_end_date) {
                // Use custom dates if available and not explicitly using project dates
                startDate = item.custom_start_date;
                endDate = item.custom_end_date;
                console.log('[DEBUG] Using custom dates:', { startDate, endDate });
            }
            // Check for item-level dates (from cart initialization)
            else if (item.start_date && item.end_date) {
                startDate = item.start_date;
                endDate = item.end_date;
                console.log('[DEBUG] Using item dates:', { startDate, endDate });
            }
            // Fallback to project dates
            else {
                // Get project dates with proper time formatting
                const projectDates = _getProjectDatesWithTime();
                startDate = projectDates.start;
                endDate = projectDates.end;
                console.log('[DEBUG] Using project dates as fallback:', { startDate, endDate });
            }

            const bookingData = {
                equipment_id: item.id,
                quantity: item.quantity || 1,
                start_date: startDate,
                end_date: endDate,
                total_amount: item.total_amount || 0.0,
                _skipRefresh: true
            };

            const result = await addEquipmentToProject(bookingData);

            if (result.success) {
                successCount++;
            } else {
                errorCount++;
                errors.push(`${item.name || item.id}: ${result.error}`);
            }
        } catch (error) {
            errorCount++;
            errors.push(`${item.name || item.id}: ${error.message}`);
            console.error(`Error adding item ${item.id}:`, error);
        }
    }

    // Refresh project data and search results once after all operations
    if (successCount > 0) {
        showToast('Обновление списка оборудования...', 'info');
        await refreshProjectDataAndSearch();
    }

    return {
        success: successCount > 0,
        successCount,
        errorCount,
        errors: errors.length > 0 ? errors : null
    };
}

/**
 * Refresh project data and equipment search results
 */
async function refreshProjectDataAndSearch() {
    try {
        // Use existing refreshProjectData function
        const success = await refreshProjectData((updatedProject) => {
            window.projectData = updatedProject;

            // Update equipment section UI
            import('../equipment/ui.js').then(({ renderEquipmentSection }) => {
                renderEquipmentSection(updatedProject);
            }).catch(importError => {
                console.error('renderEquipmentSection import error:', importError);
            });

            // Update dates column visibility
            if (typeof window.toggleEquipmentDatesColumn === 'function') {
                window.toggleEquipmentDatesColumn();
            }

            // Dispatch update event
            document.dispatchEvent(new CustomEvent('projectDataUpdated', {
                detail: { projectData: updatedProject }
            }));
        });

        if (success) {
            // Refresh equipment search results
            await refreshEquipmentSearchResults();
        }
    } catch (error) {
        console.error('Error refreshing project data and search:', error);
    }
}

/**
 * Refresh equipment search results to reflect availability changes
 */
async function refreshEquipmentSearchResults() {
    try {
        console.log('Refreshing equipment search results...');

        const searchInput = document.getElementById('barcodeInput');
        const categoryFilter = document.getElementById('categoryFilter');
        const searchResults = document.getElementById('searchResults');

        if (!searchInput || !searchResults || searchResults.children.length === 0) {
            console.log('Skipping search refresh: no active search to update');
            return;
        }

        const currentQuery = searchInput.value.trim();
        const currentCategory = categoryFilter?.value || '';

        console.log('Re-executing search with params:', { query: currentQuery, category: currentCategory });

        const { searchEquipmentInCatalog } = await import('../equipment/search.js');
        await searchEquipmentInCatalog();

        console.log('Equipment search results refreshed');

    } catch (error) {
        console.error('Equipment search refresh error:', error);
    }
}

/**
 * Get project dates with proper time formatting for bookings
 * @returns {Object} Object with start and end dates in ISO format
 * @private
 */
function _getProjectDatesWithTime() {
    const shipment = getFirstShipment();
    const startValue = shipment?.start_date || window.projectData?.start_date;
    const endValue = shipment?.end_date || window.projectData?.end_date;
    if (!startValue || !endValue) {
        throw new Error('Создайте отгрузку');
    }

    // Parse shipment dates and ensure proper time formatting
    let startDate, endDate;

    if (typeof moment !== 'undefined') {
        // Use moment for consistent parsing
        startDate = moment(startValue);
        endDate = moment(endValue);

        // If dates don't have time, set appropriate default times
        if (startDate.format('HH:mm') === '00:00') {
            startDate = startDate.hour(0).minute(0);
        }
        if (endDate.format('HH:mm') === '00:00') {
            endDate = endDate.hour(23).minute(59);
        }

        return {
            start: startDate.format('YYYY-MM-DDTHH:mm:ss'),
            end: endDate.format('YYYY-MM-DDTHH:mm:ss')
        };
    } else {
        // Fallback to native Date
        startDate = new Date(startValue);
        endDate = new Date(endValue);

        // If time is midnight, set appropriate default time
        if (startDate.getHours() === 0 && startDate.getMinutes() === 0) {
            startDate.setHours(0, 0);
        }
        if (endDate.getHours() === 0 && endDate.getMinutes() === 0) {
            endDate.setHours(23, 59);
        }

        return {
            start: startDate.toISOString(),
            end: endDate.toISOString()
        };
    }
}

/**
 * The project's first shipment (number = 1) — the legacy write target.
 */
function getFirstShipment() {
    const shipments = Array.isArray(window.projectData?.shipments)
        ? window.projectData.shipments
        : [];
    return shipments.find((shipment) => shipment.number === 1) || null;
}

/**
 * Get current shipment start date
 */
function getCurrentProjectStartDate(shipment) {
    if (!shipment || !shipment.start_date) {
        throw new Error('Создайте отгрузку');
    }
    return shipment.start_date;
}

/**
 * Get current shipment end date
 */
function getCurrentProjectEndDate(shipment) {
    if (!shipment || !shipment.end_date) {
        throw new Error('Создайте отгрузку');
    }
    return shipment.end_date;
}
