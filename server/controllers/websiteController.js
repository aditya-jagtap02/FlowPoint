import { queueManualWebsiteAudit } from '../services/audits/auditService.js';
import {
  createWebsite,
  deleteWebsite,
  getWebsiteById,
  getWebsites,
  pauseWebsite,
  resumeWebsite,
  updateWebsite,
} from '../services/websites/websiteService.js';

export const listWebsites = async (req, res, next) => {
  try {
    const query = req.validatedQuery || {};
    const result = await getWebsites({
      userId: req.user.id,
      page: query.page,
      limit: query.limit,
      status: query.status,
      search: query.search,
      sortBy: query.sortBy,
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

export const addWebsite = async (req, res, next) => {
  try {
    const website = await createWebsite(
      {
        userId: req.user.id,
        name: req.body.name,
        url: req.body.url,
      },
      { dnsLookup: req.app?.locals?.ssrfDnsLookup }
    );

    res.status(201).json({
      success: true,
      website,
    });
  } catch (error) {
    next(error);
  }
};

export const getWebsite = async (req, res, next) => {
  try {
    const website = await getWebsiteById({
      userId: req.user.id,
      websiteId: req.params.id,
    });

    res.status(200).json({
      success: true,
      website,
    });
  } catch (error) {
    next(error);
  }
};

export const editWebsite = async (req, res, next) => {
  try {
    const website = await updateWebsite(
      {
        userId: req.user.id,
        websiteId: req.params.id,
        name: req.body.name,
        url: req.body.url,
      },
      { dnsLookup: req.app?.locals?.ssrfDnsLookup }
    );

    res.status(200).json({
      success: true,
      website,
    });
  } catch (error) {
    next(error);
  }
};

export const pauseUserWebsite = async (req, res, next) => {
  try {
    const website = await pauseWebsite({
      userId: req.user.id,
      websiteId: req.params.id,
    });

    res.status(200).json({
      success: true,
      website,
    });
  } catch (error) {
    next(error);
  }
};

export const resumeUserWebsite = async (req, res, next) => {
  try {
    const website = await resumeWebsite({
      userId: req.user.id,
      websiteId: req.params.id,
    });

    res.status(200).json({
      success: true,
      website,
    });
  } catch (error) {
    next(error);
  }
};

export const removeWebsite = async (req, res, next) => {
  try {
    const result = await deleteWebsite({
      userId: req.user.id,
      websiteId: req.params.id,
    });

    res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
};

export const triggerWebsiteAudit = async (req, res, next) => {
  try {
    const audit = await queueManualWebsiteAudit({
      userId: req.user.id,
      websiteId: req.params.id,
    });

    res.status(202).json({
      success: true,
      audit,
    });
  } catch (error) {
    next(error);
  }
};
