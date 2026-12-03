from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import FxRateViewSet

router = DefaultRouter()
router.register(r'fx-rates', FxRateViewSet, basename='fx-rate')

urlpatterns = [
    path('', include(router.urls)),
]
