from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import AccountViewSet, ValuationEntryViewSet

router = DefaultRouter()
router.register(r'accounts', AccountViewSet, basename='account')
router.register(r'valuations', ValuationEntryViewSet, basename='valuation')

urlpatterns = [
    path('', include(router.urls)),
]
