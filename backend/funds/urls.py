from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import FundViewSet, FundAllocationViewSet

router = DefaultRouter()
router.register(r'funds', FundViewSet, basename='fund')
router.register(r'fund-allocations', FundAllocationViewSet, basename='fund-allocation')

urlpatterns = [
    path('', include(router.urls)),
]
