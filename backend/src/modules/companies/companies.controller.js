import { sendSuccess } from '../../utils/response.js';

/**
 * Creates thin HTTP controllers for company management endpoints.
 * @param {{ companiesService: ReturnType<import('./companies.service.js').createCompaniesService> }} deps
 */
export function createCompaniesController({ companiesService }) {
  return {
    async list(req, res) {
      const result = await companiesService.listCompanies(
        req.user.id,
        req.validated.query
      );

      return sendSuccess(res, { companies: result.companies }, 200, result.meta);
    },

    async create(req, res) {
      const company = await companiesService.createCompany(
        req.user.id,
        req.validated.body
      );

      return sendSuccess(res, { company }, 201);
    },

    async getById(req, res) {
      const company = await companiesService.getCompanyById(req.validated.params.id);

      return sendSuccess(res, { company });
    },

    async update(req, res) {
      const company = await companiesService.updateCompany(
        req.validated.params.id,
        req.validated.body
      );

      return sendSuccess(res, { company });
    },
  };
}
