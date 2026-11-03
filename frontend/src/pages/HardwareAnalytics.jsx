// Analytics tab of the Hardware Portal: history of the board's recorded sensor events.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    BarElement, CategoryScale, Chart as ChartJS, Filler, Legend, LinearScale, LineElement, PointElement, Tooltip
} from 'chart.js';
import { Bar, Line } from 'react-chartjs-2';
import {
    FiActivity, FiAlertTriangle, FiCheckCircle, FiClock, FiCpu, FiDownload, FiRefreshCw, FiTrendingUp, FiUsers, FiZap
} from 'react-icons/fi';
import api from '../api';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, BarElement, Tooltip, Legend, Filler);

const REFRESH_MS = 15000;
const RANGE_OPTIONS = [
    { value: 'today', label: 'Today' },
    { value: '7d', label: '7 days' },
    { value: 'all', label: 'All time' },
];
const STAGES = [
    { key: '0', label: 'Off', detail: 'No devices', tone: 'off' },
    { key: '50', label: '50%', detail: 'Light 1 + Fan 1', tone: 'mid' },
    { key: '100', label: '100%', detail: 'All four devices', tone: 'full' },
];

const pct = (value, digits = 0) => (value === null || value === undefined ? '--' : `${(value * 100).toFixed(digits)}%`);

function duration(seconds) {
    if (!seconds) return '0s';
    if (seconds < 60) return `${Math.round(seconds)}s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
    return `${Math.floor(seconds / 3600)}h ${Math.round((seconds % 3600) / 60)}m`;
}

const dateTime = iso => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// Chart colours come from the page's CSS variables, so they follow the light and dark themes.
function useChartColors(ref) {
    const read = useCallback(() => {
        const css = getComputedStyle(ref.current || document.documentElement);
        const v = name => css.getPropertyValue(name).trim();
        return { in: v('--hwa-in'), out: v('--hwa-out'), mid: v('--hwa-mid'), text: v('--text-muted'), grid: v('--border'), surface: v('--bg-surface') };
    }, [ref]);
    const [colors, setColors] = useState(null);
    useEffect(() => {
        setColors(read());
        const observer = new MutationObserver(() => setColors(read()));
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        return () => observer.disconnect();
    }, [read]);
    return colors;
}

function Kpi({ icon: Icon, label, value, sub, tone }) {
    return (
        <div className={`hwa-kpi ${tone ? `is-${tone}` : ''}`}>
            <span className="hwa-kpi-icon"><Icon size={16} /></span>
            <span className="hwa-kpi-label">{label}</span>
            <strong className="hwa-kpi-value">{value}</strong>
            {sub && <small>{sub}</small>}
        </div>
    );
}

function StageBar({ seconds }) {
    const total = STAGES.reduce((sum, s) => sum + (seconds?.[s.key] || 0), 0);
    return (
        <div>
            <div className="hwa-stagebar" role="img"
                aria-label={STAGES.map(s => `${s.label}: ${total ? Math.round((seconds[s.key] / total) * 100) : 0}%`).join(', ')}>
                {total === 0 ? <i className="is-empty" style={{ width: '100%' }} /> : STAGES.map(s => {
                    const share = (seconds[s.key] || 0) / total;
                    return share > 0 && <i key={s.key} className={`is-${s.tone}`} style={{ width: `${share * 100}%` }} title={`${s.label}: ${pct(share)}`} />;
                })}
            </div>
            <ul className="hwa-stage-legend">
                {STAGES.map(s => {
                    const value = seconds?.[s.key] || 0;
                    return (
                        <li key={s.key}>
                            <span className={`hwa-swatch is-${s.tone}`} aria-hidden="true" />
                            <div><strong>{s.label}</strong><small>{s.detail}</small></div>
                            <span className="hwa-num">{total ? pct(value / total) : '--'}</span>
                            <span className="hwa-num hwa-dim">{duration(value)}</span>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

function baseOptions(colors) {
    return {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        interaction: { mode: 'index', intersect: false },
        plugins: {
            legend: { display: false },
            tooltip: {
                backgroundColor: colors.surface, titleColor: colors.text, bodyColor: colors.text,
                borderColor: colors.grid, borderWidth: 1, padding: 10, boxPadding: 4,
            },
        },
        scales: {
            x: { grid: { display: false }, border: { color: colors.grid }, ticks: { color: colors.text, font: { size: 11 } } },
            y: { beginAtZero: true, grid: { color: colors.grid }, border: { display: false }, ticks: { color: colors.text, font: { size: 11 }, precision: 0 } },
        },
    };
}

function SessionTimeline({ session, colors }) {
    const data = useMemo(() => ({
        datasets: [{
            label: 'Students in room',
            data: session.timeline.map(p => ({ x: p.minute, y: p.students, load: p.load })),
            stepped: 'before',
            borderColor: colors.in,
            backgroundColor: `${colors.in}26`,
            borderWidth: 2,
            fill: true,
            pointRadius: 0,
            pointHoverRadius: 5,
            pointHoverBackgroundColor: colors.in,
        }],
    }), [session, colors]);

    const options = useMemo(() => {
        const o = baseOptions(colors);
        o.scales.x = { ...o.scales.x, type: 'linear', min: 0, title: { display: true, text: 'Minutes from session start', color: colors.text, font: { size: 11 } } };
        o.scales.y = { ...o.scales.y, title: { display: true, text: 'Students', color: colors.text, font: { size: 11 } } };
        o.plugins.tooltip.callbacks = {
            title: items => `${items[0].parsed.x.toFixed(1)} min`,
            label: item => ` ${item.parsed.y} students · load ${item.raw.load}%`,
        };
        return o;
    }, [colors]);

    return <div className="hwa-chart"><Line data={data} options={options} /></div>;
}

function HourlyTraffic({ hourly, colors }) {
    // Show the hours that had activity, padded by one hour each side, so the bars stay readable.
    const active = hourly.entries.map((n, h) => n + hourly.exits[h] > 0 ? h : null).filter(h => h !== null);
    const first = active.length ? Math.max(0, active[0] - 1) : 8;
    const last = active.length ? Math.min(23, active[active.length - 1] + 1) : 17;
    const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);

    const data = {
        labels: hours.map(h => `${String(h).padStart(2, '0')}:00`),
        datasets: [
            { label: 'Entries', data: hours.map(h => hourly.entries[h]), backgroundColor: colors.in },
            { label: 'Exits', data: hours.map(h => hourly.exits[h]), backgroundColor: colors.out },
        ].map(d => ({ ...d, borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: 'start', borderWidth: { left: 1, right: 1 }, borderColor: colors.surface, maxBarThickness: 28 })),
    };
    const options = baseOptions(colors);

    return (
        <>
            <ul className="hwa-legend">
                <li><span className="hwa-swatch is-in" aria-hidden="true" />Entries</li>
                <li><span className="hwa-swatch is-out" aria-hidden="true" />Exits</li>
            </ul>
            <div className="hwa-chart is-short"><Bar data={data} options={options} /></div>
        </>
    );
}

function CountCheck({ session }) {
    if (session.jumps.length === 0) {
        return <span className="hwa-badge is-good"><FiCheckCircle size={12} />{session.consistent_steps}/{session.steps}</span>;
    }
    const jump = session.jumps[0];
    return (
        <span className="hwa-badge is-warn" title={session.jumps.map(j => `${j.from} → ${j.to} at ${new Date(j.at).toLocaleTimeString()}`).join('\n')}>
            <FiAlertTriangle size={12} />{session.consistent_steps}/{session.steps} · jump {jump.from}→{jump.to}
        </span>
    );
}

function exportCsv(sessions, range) {
    const header = ['session', 'start', 'end', 'duration_seconds', 'entries', 'exits', 'peak_students', 'count_steps', 'consistent_steps', 'count_jumps', 'device_time_saved'];
    const lines = sessions.map(s => [
        s.id, s.start, s.end, s.duration_seconds, s.entries, s.exits, s.peak, s.steps, s.consistent_steps,
        s.jumps.map(j => `${j.from}->${j.to}`).join(' '), s.device_time_saved === null ? '' : s.device_time_saved.toFixed(4),
    ].join(','));
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href: url, download: `hardware-sessions-${range}.csv` });
    link.click();
    URL.revokeObjectURL(url);
}

function ModelComparison({ model }) {
    const metrics = model?.metrics;
    const rows = [
        ['Question', 'How full will a timetabled class be?', 'Will the board\'s load stage change in the next minute?'],
        ['Scope', 'All department rooms, hours or days ahead', 'One demo board and doorway, 60 seconds ahead'],
        ['Inputs', 'Timetable: day, hour, type, batch, section, week, past attendance', 'Live sensors: headcount, load, entries and exits in the last 1 and 5 minutes, idle time'],
        ['Output', 'One of 5 occupancy levels', 'Load stage 0%, 50% or 100%'],
        ['Drives', 'Device recommendations and energy estimates', 'Nothing: advice only. The firmware switches by headcount'],
    ];
    return (
        <section className="hwp-card" aria-labelledby="hwa-models-title">
            <div className="hwp-card-head">
                <h2 id="hwa-models-title">Two models, two jobs</h2>
                <span className="hwp-tag">Both Random Forest · no shared data</span>
            </div>
            <div className="hwa-table-wrap">
                <table className="hwa-table hwa-compare">
                    <thead><tr><th scope="col" /><th scope="col">Department model</th><th scope="col">Hardware forecast</th></tr></thead>
                    <tbody>
                        {rows.map(([label, a, b]) => (
                            <tr key={label}><th scope="row">{label}</th><td>{a}</td><td>{b}</td></tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {metrics && (
                <dl className="hwa-model-stats">
                    <div><dt>Hardware forecast accuracy</dt><dd>{pct(metrics.model.accuracy, 1)}</dd></div>
                    <div><dt>No-change guess</dt><dd>{pct(metrics.baseline.accuracy, 1)}</dd></div>
                    <div><dt>Load changes caught</dt><dd>{pct(metrics.changes_caught, 1)}</dd></div>
                    <div><dt>Trained on</dt><dd>{model.real_sessions} real · {model.simulated_sessions} simulated</dd></div>
                </dl>
            )}
            <p className="hwp-footnote">
                Hardware forecast scores come mostly from simulated sessions, so they are not real-world accuracy. Retrain it from the Live tab after recording real sessions.
            </p>
        </section>
    );
}

function HardwareAnalytics({ model }) {
    const rootRef = useRef(null);
    const colors = useChartColors(rootRef);
    const [range, setRange] = useState('all');
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [selectedId, setSelectedId] = useState(null);

    const load = useCallback(async (quiet) => {
        if (!quiet) setLoading(true);
        try {
            const res = await api.get('/api/hardware/analytics', { params: { range } });
            setData(res.data);
            setError('');
        } catch (err) {
            setError(err.response?.data?.message || 'Analytics could not be loaded.');
        } finally {
            setLoading(false);
        }
    }, [range]);

    useEffect(() => {
        load(false);
        const timer = setInterval(() => load(true), REFRESH_MS);
        return () => clearInterval(timer);
    }, [load]);

    const sessions = data?.sessions ?? [];
    const kpis = data?.kpis;
    const selected = sessions.find(s => s.id === selectedId) ?? sessions[sessions.length - 1] ?? null;
    const consistency = kpis?.steps ? kpis.consistent_steps / kpis.steps : null;

    return (
        <div className="hwa" ref={rootRef}>
            <div className="hwa-toolbar">
                <div className="hwa-segmented" role="group" aria-label="Time range">
                    {RANGE_OPTIONS.map(o => (
                        <button key={o.value} type="button" className={range === o.value ? 'is-active' : ''}
                            aria-pressed={range === o.value} onClick={() => { setRange(o.value); setSelectedId(null); }}>
                            {o.label}
                        </button>
                    ))}
                </div>
                <div className="hwa-toolbar-right">
                    {data && <span className="hwp-muted">Updated {new Date(data.generated_at).toLocaleTimeString()}</span>}
                    <button type="button" className="hwa-btn" onClick={() => load(false)} disabled={loading}>
                        <FiRefreshCw size={14} className={loading ? 'is-spinning' : ''} />Refresh
                    </button>
                    <button type="button" className="hwa-btn" onClick={() => exportCsv(sessions, range)} disabled={!sessions.length}>
                        <FiDownload size={14} />Export CSV
                    </button>
                </div>
            </div>

            {error && (
                <div className="hwp-notice is-bad" role="alert">
                    <FiAlertTriangle size={18} />
                    <div><strong>Analytics unavailable</strong><span>{error}</span></div>
                </div>
            )}

            <div className="hwa-kpis">
                <Kpi icon={FiActivity} label="Sessions" value={kpis?.sessions ?? '--'} sub={kpis ? `${duration(kpis.monitored_seconds)} monitored` : null} />
                <Kpi icon={FiUsers} label="Movements" value={kpis ? kpis.entries + kpis.exits : '--'} sub={kpis ? `${kpis.entries} in · ${kpis.exits} out` : null} />
                <Kpi icon={FiTrendingUp} label="Peak headcount" value={kpis?.peak_students ?? '--'} sub="Highest count in a session" />
                <Kpi icon={FiZap} label="Device-time saved" value={pct(kpis?.device_time_saved)} sub="vs all four devices on" tone="good" />
                <Kpi icon={FiCheckCircle} label="Count consistency" value={pct(consistency, 1)}
                    sub={kpis ? `${kpis.consistent_steps}/${kpis.steps} steps · ${kpis.count_jumps} jump${kpis.count_jumps === 1 ? '' : 's'}` : null}
                    tone={kpis?.count_jumps ? 'warn' : 'good'} />
                <Kpi icon={FiCpu} label="Board restarts" value={kpis?.restarts ?? '--'} sub={kpis?.last_event ? `Last event ${dateTime(kpis.last_event)}` : 'No events'} />
            </div>

            {data && sessions.length === 0 ? (
                <section className="hwp-card hwa-empty">
                    <FiClock size={24} />
                    <strong>No sessions in this range</strong>
                    <p className="hwp-muted">Sensor events are recorded automatically while the board is connected. Pick a longer range or walk past a sensor.</p>
                </section>
            ) : (
                <>
                    <div className="hwa-grid">
                        <section className="hwp-card" aria-labelledby="hwa-timeline-title">
                            <div className="hwp-card-head">
                                <h2 id="hwa-timeline-title">Session occupancy</h2>
                                {selected && <span className="hwp-tag">Session {selected.id} · {dateTime(selected.start)}</span>}
                            </div>
                            <p className="hwp-muted hwa-sub">Headcount over the session. The board runs half load from 1 student and full load from 6.</p>
                            {selected && colors ? <SessionTimeline session={selected} colors={colors} /> : <div className="hwa-chart hwa-skeleton" />}
                        </section>

                        <section className="hwp-card" aria-labelledby="hwa-stage-title">
                            <div className="hwp-card-head">
                                <h2 id="hwa-stage-title">Time at each load stage</h2>
                                <span className="hwp-muted">{selected ? `Session ${selected.id}` : ''}</span>
                            </div>
                            <StageBar seconds={selected?.stage_seconds} />
                            <div className="hwa-saved">
                                <span>Device-time saved this session</span>
                                <strong>{pct(selected?.device_time_saved)}</strong>
                            </div>
                            <h3 className="hwp-subhead hwa-range-head">Whole range</h3>
                            <StageBar seconds={data?.stage_seconds} />
                        </section>
                    </div>

                    <div className="hwa-grid is-even">
                        <section className="hwp-card" aria-labelledby="hwa-hourly-title">
                            <div className="hwp-card-head">
                                <h2 id="hwa-hourly-title">Traffic by hour</h2>
                                <span className="hwp-muted">Local time</span>
                            </div>
                            {data && colors ? <HourlyTraffic hourly={data.hourly} colors={colors} /> : <div className="hwa-chart is-short hwa-skeleton" />}
                        </section>
                        <ModelComparison model={model} />
                    </div>

                    <section className="hwp-card" aria-labelledby="hwa-sessions-title">
                        <div className="hwp-card-head">
                            <h2 id="hwa-sessions-title">Sessions</h2>
                            <span className="hwp-muted">Select a row to chart it</span>
                        </div>
                        <div className="hwa-table-wrap">
                            <table className="hwa-table hwa-sessions">
                                <thead>
                                    <tr>
                                        <th scope="col">#</th><th scope="col">Started</th><th scope="col">Duration</th>
                                        <th scope="col" className="is-num">In</th><th scope="col" className="is-num">Out</th>
                                        <th scope="col" className="is-num">Peak</th><th scope="col">Count check</th>
                                        <th scope="col" className="is-num">Saved</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {[...sessions].reverse().map(s => (
                                        <tr key={s.id} className={selected?.id === s.id ? 'is-selected' : ''}
                                            tabIndex={0} aria-selected={selected?.id === s.id}
                                            onClick={() => setSelectedId(s.id)}
                                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedId(s.id); } }}>
                                            <td className="hwa-dim">{s.id}</td>
                                            <td>{dateTime(s.start)}{s.restart_after && <small>Board restarted after</small>}</td>
                                            <td>{duration(s.duration_seconds)}</td>
                                            <td className="is-num">{s.entries}</td>
                                            <td className="is-num">{s.exits}</td>
                                            <td className="is-num">{s.peak}</td>
                                            <td><CountCheck session={s} /></td>
                                            <td className="is-num">{pct(s.device_time_saved)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <p className="hwp-footnote">
                            Device-time saved compares the devices the board actually ran with all four running for the whole session. The rig&apos;s wattage is not metered, so this is time, not kWh. A count jump is a step that did not move by exactly one, such as a missed sensor reading.
                        </p>
                    </section>
                </>
            )}
        </div>
    );
}

export default HardwareAnalytics;
