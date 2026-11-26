export default function PlaceholderPage({ title, route, description }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        <span className="rounded-full bg-slate-100 px-3 py-1 font-mono text-xs text-slate-600">
          {route}
        </span>
      </div>
      <p className="mt-3 text-sm text-slate-600">{description}</p>
    </section>
  );
}
