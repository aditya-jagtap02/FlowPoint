import {
  generateAuditRecommendations,
  getAuditRecommendations,
} from '../services/ai/recommendationService.js';

export const getAuditRecommendationsHandler = async (req, res, next) => {
  try {
    const result = await getAuditRecommendations({
      userId: req.user.id,
      auditId: req.params.id,
    });

    res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
};

export const generateAuditRecommendationsHandler = async (req, res, next) => {
  try {
    const regenerate = Boolean(req.body?.regenerate);
    const deps = req.app?.locals?.aiProvider ? { aiProvider: req.app.locals.aiProvider } : undefined;
    const result = await generateAuditRecommendations(
      {
        userId: req.user.id,
        auditId: req.params.id,
        regenerate,
      },
      deps
    );

    res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
};
