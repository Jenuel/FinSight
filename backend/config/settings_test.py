from dotenv import load_dotenv
load_dotenv()
from config.settings import *
DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.sqlite3',
        'NAME': ':memory:',
    }
}

# Fast hashing: tests create many users and the default hasher is deliberately slow.
PASSWORD_HASHERS = ['django.contrib.auth.hashers.MD5PasswordHasher']

# The per-user rate (600/min) counts requests in the cache, which lives for the
# whole run, and on in-memory SQLite every test's first user gets the same id
# (the rolled-back transaction reuses it). So the whole suite shares one
# user's allowance and fails with 429s once it passes 600 requests a minute.
# The anonymous and reports rates are left as they are: tests rely on them.
REST_FRAMEWORK = {
    **REST_FRAMEWORK,
    'DEFAULT_THROTTLE_RATES': {**REST_FRAMEWORK['DEFAULT_THROTTLE_RATES'], 'user': '100000/min'},
}
