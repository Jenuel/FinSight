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
