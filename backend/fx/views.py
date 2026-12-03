from rest_framework import viewsets
from .models import FxRate
from .serializers import FxRateSerializer


class FxRateViewSet(viewsets.ModelViewSet):
    serializer_class = FxRateSerializer

    def get_queryset(self):
        queryset = FxRate.objects.filter(user=self.request.user)
        currency = self.request.query_params.get('currency')
        if currency:
            queryset = queryset.filter(currency=currency.upper())
        return queryset

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)
