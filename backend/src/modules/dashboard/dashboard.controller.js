import { sendSuccess } from '../../utils/response.js';

/**
 * Creates thin HTTP controllers for dashboard endpoints.
 * @param {{ dashboardService: ReturnType<import('./dashboard.service.js').createDashboardService> }} deps
 */
export function createDashboardController({ dashboardService }) {
  return {
    async getOverview(req, res) {
      const overview = await dashboardService.getOverview(
        req.user.id,
        req.validated.query
      );
      return sendSuccess(res, overview);
    },
  };
}
