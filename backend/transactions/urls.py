from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import TransactionViewSet, TransferViewSet

router = DefaultRouter()
router.register(r'transactions', TransactionViewSet, basename='transaction')
router.register(r'transfers', TransferViewSet, basename='transfer')

urlpatterns = [
    path('', include(router.urls)),
]
