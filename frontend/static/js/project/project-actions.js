/**
 * Project actions functionality
 */

import { api } from '../utils/api.js';
import { showToast } from '../utils/common.js';
import { updateProjectData } from './project-details.js';

/**
 * Update project status
 * @param {string} projectId - Project ID
 * @param {string} status - New status
 */
export async function updateProjectStatus(projectId, status) {
    try {
        await api.patch(`/projects/${projectId}`, { status });
        const completeProjectData = await api.get(`/projects/${projectId}`);
        updateProjectData(completeProjectData);
        showToast('Статус проекта обновлен', 'success');
    } catch (error) {
        console.error('Error updating project status:', error);
        const statusSelect = document.getElementById('projectStatus');
        const currentStatus =
            document.getElementById('project-status')?.value ||
            window.projectData?.status;
        if (statusSelect && currentStatus) {
            statusSelect.value = currentStatus;
        }
        // The rejection may be caused by a stale page (e.g. a shipment was
        // created concurrently); reload the project so the COMPLETED lock
        // and status badge reflect the server state.
        try {
            const freshProject = await api.get(`/projects/${projectId}`);
            updateProjectData(freshProject);
        } catch (refreshError) {
            console.error('Error refreshing project status:', refreshError);
        }
        showToast(error.message || 'Ошибка при обновлении статуса', 'danger');
    }
}

/**
 * Delete project
 * @param {string} projectId - Project ID
 */
export async function deleteProject(projectId) {
    try {
        await api.delete(`/projects/${projectId}`);

        // Close the modal first
        const deleteModal = document.getElementById('deleteProjectModal');
        if (deleteModal) {
            const modal = bootstrap.Modal.getInstance(deleteModal);
            if (modal) {
                modal.hide();
            }
        }

        // Show success message and redirect
        showToast('Проект успешно удален', 'success');
        setTimeout(() => {
            window.location.href = '/projects';
        }, 1500);
    } catch (error) {
        console.error('Error deleting project:', error);
        showToast('Ошибка при удалении проекта', 'danger');
    }
}
