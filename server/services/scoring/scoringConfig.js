export const CATEGORY_WEIGHTS = Object.freeze({
  seo: 0.45,
  accessibility: 0.30,
  performance: 0.25,
});

export const SEVERITY_MULTIPLIERS = Object.freeze({
  critical: 1,
  warning: 0.55,
  info: 0.25,
});

/**
 * Normalized check-family weights summing to exactly 100 within each category.
 * Check families group mutually exclusive or related checkIds (e.g., missing title vs title length)
 * so a single underlying problem is never double-penalized beyond its family weight.
 */
export const CHECK_FAMILIES = Object.freeze({
  seo: [
    {
      family: 'title',
      weight: 15,
      scope: 'page',
      checkIds: ['seo_missing_title', 'seo_title_length'],
      severityOverride: { seo_missing_title: 1, seo_title_length: 0.4 },
    },
    {
      family: 'meta_description',
      weight: 13,
      scope: 'page',
      checkIds: ['seo_missing_meta_description', 'seo_meta_description_length'],
      severityOverride: { seo_missing_meta_description: 1, seo_meta_description_length: 0.4 },
    },
    {
      family: 'h1',
      weight: 12,
      scope: 'page',
      checkIds: ['seo_missing_h1', 'seo_multiple_h1'],
      severityOverride: { seo_missing_h1: 1, seo_multiple_h1: 0.5 },
    },
    {
      family: 'canonical',
      weight: 9,
      scope: 'page',
      checkIds: ['seo_missing_canonical', 'seo_invalid_canonical', 'seo_external_canonical'],
    },
    {
      family: 'broken_links',
      weight: 14,
      scope: 'site',
      checkIds: ['seo_broken_link'],
    },
    {
      family: 'duplicate_title',
      weight: 7,
      scope: 'site',
      checkIds: ['seo_duplicate_title'],
    },
    {
      family: 'duplicate_meta_description',
      weight: 6,
      scope: 'site',
      checkIds: ['seo_duplicate_meta_description'],
    },
    {
      family: 'img_alt',
      weight: 6,
      scope: 'page',
      checkIds: ['seo_img_missing_alt'],
    },
    {
      family: 'heading_hierarchy',
      weight: 4,
      scope: 'page',
      checkIds: ['seo_heading_hierarchy'],
    },
    {
      family: 'viewport',
      weight: 4,
      scope: 'page',
      checkIds: ['seo_missing_viewport'],
    },
    {
      family: 'html_lang',
      weight: 4,
      scope: 'page',
      checkIds: ['seo_missing_html_lang'],
    },
    {
      family: 'noindex',
      weight: 2,
      scope: 'page',
      checkIds: ['seo_noindex_directive'],
    },
    {
      family: 'open_graph',
      weight: 2,
      scope: 'page',
      checkIds: ['seo_open_graph_incomplete'],
    },
    {
      family: 'robots_txt',
      weight: 1,
      scope: 'site',
      checkIds: ['seo_robots_txt_missing'],
    },
    {
      family: 'sitemap',
      weight: 1,
      scope: 'site',
      checkIds: ['seo_sitemap_missing'],
    },
  ],
  accessibility: [
    {
      family: 'html_lang',
      weight: 15,
      scope: 'page',
      checkIds: ['a11y_missing_html_lang'],
    },
    {
      family: 'page_title',
      weight: 12,
      scope: 'page',
      checkIds: ['a11y_missing_page_title'],
    },
    {
      family: 'img_alt',
      weight: 18,
      scope: 'page',
      checkIds: ['a11y_img_missing_alt'],
    },
    {
      family: 'button_name',
      weight: 15,
      scope: 'page',
      checkIds: ['a11y_button_missing_name'],
    },
    {
      family: 'form_label',
      weight: 15,
      scope: 'page',
      checkIds: ['a11y_form_control_missing_label'],
    },
    {
      family: 'link_name',
      weight: 8,
      scope: 'page',
      checkIds: ['a11y_link_missing_name'],
    },
    {
      family: 'heading_hierarchy',
      weight: 5,
      scope: 'page',
      checkIds: ['a11y_heading_hierarchy_skip'],
    },
    {
      family: 'empty_heading',
      weight: 4,
      scope: 'page',
      checkIds: ['a11y_empty_heading'],
    },
    {
      family: 'viewport',
      weight: 4,
      scope: 'page',
      checkIds: ['a11y_missing_viewport', 'a11y_viewport_zoom_disabled'],
    },
    {
      family: 'table_headers',
      weight: 2,
      scope: 'page',
      checkIds: ['a11y_table_missing_headers'],
    },
    {
      family: 'iframe_title',
      weight: 2,
      scope: 'page',
      checkIds: ['a11y_iframe_missing_title'],
    },
  ],
  performance: [
    {
      family: 'response_time',
      weight: 35,
      scope: 'page',
      checkIds: ['perf_slow_response'],
      availabilityKey: 'responseTimeStatus',
    },
    {
      family: 'html_size',
      weight: 25,
      scope: 'page',
      checkIds: ['perf_large_html'],
      availabilityKey: 'htmlSizeStatus',
    },
    {
      family: 'render_blocking_scripts',
      weight: 20,
      scope: 'page',
      checkIds: ['perf_render_blocking_scripts'],
    },
    {
      family: 'excessive_scripts',
      weight: 10,
      scope: 'page',
      checkIds: ['perf_excessive_scripts'],
    },
    {
      family: 'excessive_stylesheets',
      weight: 5,
      scope: 'page',
      checkIds: ['perf_excessive_stylesheets'],
    },
    {
      family: 'images_missing_dimensions',
      weight: 5,
      scope: 'page',
      checkIds: ['perf_images_missing_dimensions'],
    },
  ],
});
