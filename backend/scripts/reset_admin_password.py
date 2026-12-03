"""Set a new password for an admin account, typed privately at the prompt.

Usage (from backend/):  python scripts/reset_admin_password.py [email]
Writes to the database DATABASE_URL points at (Supabase), or local SQLite when it is empty.
"""
import os
import sys
from getpass import getpass

import bcrypt
import sqlalchemy as sa
from dotenv import load_dotenv

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
load_dotenv(os.path.join(BACKEND_DIR, '.env'))

email = sys.argv[1] if len(sys.argv) > 1 else 'admin@smart.com'
url = os.getenv('DATABASE_URL') or 'sqlite:///' + os.path.join(BACKEND_DIR, 'instance', 'smart_classroom.db')
target = 'Supabase' if url.startswith('postgres') else 'local SQLite'

password = getpass(f'New password for {email} ({target}): ')
if len(password) < 8:
    sys.exit('Password must be at least 8 characters.')
if password != getpass('Type it again: '):
    sys.exit('Passwords did not match. Nothing changed.')

hashed = bcrypt.hashpw(password.encode('utf-8'), bcrypt.gensalt()).decode('utf-8')
engine = sa.create_engine(url, connect_args={'connect_timeout': 15} if target == 'Supabase' else {})
with engine.begin() as conn:
    updated = conn.execute(
        sa.text('UPDATE "user" SET password_hash = :h, is_active_account = :active WHERE email = :e AND role = :role'),
        {'h': hashed, 'active': True, 'e': email, 'role': 'admin'},
    ).rowcount

print(f'Password updated for {email} in {target}.' if updated else f'No admin account with email {email} in {target}.')
