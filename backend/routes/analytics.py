from datetime import timezone
from flask import Blueprint, jsonify, request
from models import db, Classroom, EnergyDecision, User
from services import EnergyService, ReportingService
from flask_jwt_extended import jwt_required, get_jwt_identity
from datetime import datetime, timedelta
from sqlalchemy import func, extract

analytics_bp = Blueprint('analytics', __name__)

def get_user_now():
    """System-wide anchor for UTC+5 alignment."""
    return datetime.now(timezone.utc) + timedelta(hours=5)

# Occupancy level -> representative % for averaging. Covers the five model levels
# (Empty/Trace/Light/Balanced/Maximum) plus the legacy Low/Medium/High labels.
OCC_MAP = {'Empty': 0, 'Trace': 5, 'Light': 30, 'Balanced': 60, 'Maximum': 100,
           'Low': 15, 'Medium': 45, 'High': 82}
RANGE_DAYS = {'1w': 7, '1m': 30}


def range_utc_start(range_param, user_now):
    """UTC start of the requested range, or None for 'all'. '1w'/'1m' are rolling windows."""
    if range_param == 'all':
        return None
    local_midnight = user_now.replace(hour=0, minute=0, second=0, microsecond=0)
    days = RANGE_DAYS.get(range_param)
    local_start = local_midnight - timedelta(days=days - 1) if days else local_midnight
    return local_start - timedelta(hours=5)


def in_range(query, utc_start):
    return query if utc_start is None else query.filter(EnergyDecision.timestamp >= utc_start)


def avg_occupancy(levels):
    return round(sum(OCC_MAP.get(o, 0) for o in levels) / len(levels)) if levels else 0


def local_day_bounds_utc(local_date):
    start = datetime.combine(local_date, datetime.min.time()) - timedelta(hours=5)
    return start, start + timedelta(days=1)


@analytics_bp.route('/api/dashboard/stats', methods=['GET'])
@jwt_required()
def get_stats():
    user_id = get_jwt_identity()
    user = db.session.get(User, user_id)
    range_param = request.args.get('range', '1w')
    user_now = get_user_now()
    utc_start = range_utc_start(range_param, user_now)

    decisions_count = in_range(EnergyDecision.query, utc_start).count()
    savings = in_range(db.session.query(func.sum(EnergyDecision.energy_saved_kwh)), utc_start).scalar() or 0
    # Baseline: every decision interval would have used the full 3.5 kWh without optimisation
    baseline_energy = round(decisions_count * 3.5, 1)
    levels = [o for (o,) in in_range(db.session.query(EnergyDecision.predicted_occupancy), utc_start).all()]

    # Lets the UI explain an empty range instead of showing unexplained zeros
    last_ts = db.session.query(func.max(EnergyDecision.timestamp)).scalar()

    stats = {
        'energy_saved': round(float(savings), 1),
        'baseline_energy': baseline_energy,
        'active_classrooms': Classroom.query.count(),
        'avg_occupancy': avg_occupancy(levels),
        'co2_reduced': round(float(savings) * 0.0005, 2),
        'total_decisions': decisions_count,
        'today_estimation': ReportingService.get_today_estimation(),
        'last_decision_at': (last_ts + timedelta(hours=5)).isoformat() if last_ts else None
    }

    if user and user.role == 'admin':
        from ml_engine import get_ml_engine
        profile = get_ml_engine().get_intelligence_profile()
        week_start = range_utc_start('1w', user_now)
        stats.update({
            'saved_today': EnergyService.get_daily_summary()['savings'],
            'weekly_savings': round(float(db.session.query(func.sum(EnergyDecision.energy_saved_kwh)).filter(EnergyDecision.timestamp >= week_start).scalar() or 0), 2),
            'efficiency_growth': profile['delta'],
            'growth_label': 'higher' if profile['delta'] >= 0 else 'lower'
        })

    return jsonify(stats)


def _sum_and_levels(rows):
    return round(float(sum(r[0] or 0 for r in rows)), 2), avg_occupancy([r[1] for r in rows])


@analytics_bp.route('/api/dashboard/charts', methods=['GET'])
@jwt_required()
def get_chart_data():
    user_now = get_user_now()
    range_param = request.args.get('range', '1w')
    labels, values, occ_values = [], [], []
    today_projection = ReportingService.get_today_estimation()
    cols = (EnergyDecision.energy_saved_kwh, EnergyDecision.predicted_occupancy)

    if range_param == '1d':
        labels = ['8AM', '9AM', '10AM', '11AM', '12PM', '1PM', '2PM', '3PM']
        day_start_utc, _ = local_day_bounds_utc(user_now.date())
        for h in range(8, 16):
            h_start = day_start_utc + timedelta(hours=h)
            rows = db.session.query(*cols).filter(EnergyDecision.timestamp >= h_start,
                                                  EnergyDecision.timestamp < h_start + timedelta(hours=1)).all()
            saved, occ = _sum_and_levels(rows)
            values.append(saved)
            occ_values.append(occ)

    elif range_param == 'all':
        # One bar per local day that has decisions, so a sparse history stays readable
        by_day = {}
        for ts, saved, occ in db.session.query(EnergyDecision.timestamp, *cols).all():
            by_day.setdefault((ts + timedelta(hours=5)).date(), []).append((saved, occ))
        for day in sorted(by_day)[-60:]:
            saved, occ = _sum_and_levels(by_day[day])
            labels.append(day.strftime('%d %b'))
            values.append(saved)
            occ_values.append(occ)

    else:
        days = RANGE_DAYS.get(range_param, 7)
        for i in range(days - 1, -1, -1):
            local_date = (user_now - timedelta(days=i)).date()
            labels.append(local_date.strftime('%a') if range_param == '1w' else local_date.strftime('%d %b'))
            # Weekend shutdown: campus closed, nothing to save
            if local_date.weekday() >= 5:
                values.append(0)
                occ_values.append(0)
                continue
            d_start, d_end = local_day_bounds_utc(local_date)
            rows = db.session.query(*cols).filter(EnergyDecision.timestamp >= d_start,
                                                  EnergyDecision.timestamp < d_end).all()
            saved, occ = _sum_and_levels(rows)
            values.append(saved)
            occ_values.append(occ)

    return jsonify({
        'weekly': {'labels': labels, 'data': values, 'today_projection': today_projection},
        'hourly': {'labels': labels, 'data': occ_values}
    })


@analytics_bp.route('/api/decisions/recent', methods=['GET'])
@jwt_required()
def get_recent_decisions():
    range_param = request.args.get('range', '1w')
    utc_start = range_utc_start(range_param, get_user_now())
    order = EnergyDecision.timestamp.desc() if range_param == '1d' else EnergyDecision.energy_saved_kwh.desc()
    decisions = in_range(EnergyDecision.query, utc_start).order_by(order).limit(10).all()
    return jsonify([{
        'id': d.id,
        'classroom': d.classroom.name if d.classroom else "Unknown Room",
        'timestamp': (d.timestamp + timedelta(hours=5)).strftime('%d %b %H:%M' if range_param == 'all' else '%H:%M'),
        'occupancy': d.predicted_occupancy,
        'saved': d.energy_saved_kwh
    } for d in decisions])

@analytics_bp.route('/api/health', methods=['GET'])
def health_check():
    return jsonify({'status': 'healthy', 'database': 'connected'})
