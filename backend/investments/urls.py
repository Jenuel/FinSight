from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import SecurityViewSet, PriceViewSet, InvestmentTransactionViewSet, holdings

router = DefaultRouter()
router.register(r'securities', SecurityViewSet, basename='security')
router.register(r'prices', PriceViewSet, basename='price')
router.register(r'investment-transactions', InvestmentTransactionViewSet, basename='investment-transaction')

urlpatterns = [
    path('holdings/', holdings, name='holdings'),
    path('', include(router.urls)),
]
