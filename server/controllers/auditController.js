import {
  getUserAuditById,
  getUserAuditPages,
  getUserDashboardSummary,
  listUserAudits,
} from '../services/audits/auditReadService.js';

export const getAudits = async (req, res, next) => {
  try {
    const query = req.validatedQuery || {};
    const result = await listUserAudits({
      userId: req.user.id,
      page: query.page,
      limit: query.limit,
      websiteId: query.websiteId,
      status: query.status,
      startDate: query.startDate,
      endDate: query.endDate,
      sortOrder: query.sortOrder,
    });

    res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
};

export const getAuditDetail = async (req, res, next) => {
  try {
    const audit = await getUserAuditById({
      userId: req.user.id,
      auditId: req.params.id,
    });

    res.status(200).json({
      success: true,
      audit,
    });
  } catch (error) {
    next(error);
  }
};

export const getAuditPages = async (req, res, next) => {
  try {
    const query = req.validatedQuery || {};
    const result = await getUserAuditPages({
      userId: req.user.id,
      auditId: req.params.id,
      page: query.page,
      limit: query.limit,
      url: query.url,
      severity: query.severity,
      category: query.category,
    });

    res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
};

export const getDashboardSummary = async (req, res, next) => {
  try {
    const summary = await getUserDashboardSummary({
      userId: req.user.id,
    });

    res.status(200).json({
      success: true,
      summary,
    });
  } catch (error) {
    next(error);
  }
};
