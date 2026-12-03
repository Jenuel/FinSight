from django.urls import path
from .views import net_worth

urlpatterns = [
    path('net-worth/', net_worth, name='net-worth'),
]
