import { sendSuccess } from '../../utils/response.js';

/**
 * Creates thin HTTP controllers for posts & social feed endpoints.
 * @param {{ postsService: ReturnType<import('./posts.service.js').createPostsService> }} deps
 */
export function createPostsController({ postsService }) {
  return {
    async create(req, res) {
      const post = await postsService.createPost(req.validated.body);
      const processing = postsService.postProcessor?.getPostProcessingStatus(post.id) ?? null;
      return sendSuccess(
        res,
        processing ? { post, processing } : { post },
        201
      );
    },

    async getProcessingStatus(req, res) {
      const processing = await postsService.getPostProcessingStatus(req.validated.params.id);
      return sendSuccess(res, { processing });
    },

    async list(req, res) {
      const result = await postsService.listPosts(req.validated.query);
      return sendSuccess(res, { posts: result.posts }, 200, result.meta);
    },

    async getById(req, res) {
      const post = await postsService.getPostById(req.validated.params.id);
      return sendSuccess(res, { post });
    },

    async remove(req, res) {
      const deleted = await postsService.deletePost(req.validated.params.id);
      return sendSuccess(res, { deleted: true, post: deleted });
    },

    async listByAgent(req, res) {
      const result = await postsService.listAgentPosts(
        req.validated.params.id,
        req.validated.query
      );
      return sendSuccess(
        res,
        { agent: result.agent, posts: result.posts },
        200,
        result.meta
      );
    },
  };
}
