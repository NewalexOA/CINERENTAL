"""Error messages for exceptions.

This module defines error messages used in exceptions throughout the application.
Messages are grouped by category/domain for better organization.
"""


# Project related error messages
class ProjectErrorMessages:
    """Error messages related to projects."""

    PROJECT_NOT_FOUND = 'Проект с ID {} не найден'
    CLIENT_NOT_FOUND = 'Клиент с ID {} не найден'
    BOOKING_NOT_FOUND = 'Бронирование с ID {} не найдено'
    CANCELLED_BOOKING_NOT_ACCEPTABLE = (
        'Бронирование {} отменено и не может участвовать в приёмке'
    )
    BOOKING_STATUS_NOT_ACCEPTABLE = (
        'Бронирование {} в статусе {} нельзя отметить как принятое'
    )
    BOOKING_NOT_AVAILABLE_FOR_REVERT = (
        'Бронирование {} нельзя вернуть в ACTIVE: '
        'оборудование занято на период брони'
    )
    SHIPMENT_NOT_FOUND = 'Отгрузка с ID {} не найдена'
    BOOKING_NOT_IN_SHIPMENT = 'Бронирование {} не принадлежит отгрузке {}'
    REMOVED_BOOKING_NOT_ACCEPTABLE = (
        'Позиция {} удалена из отгрузки и не может участвовать в приёмке'
    )
    INVALID_SHIPMENT_STATUS_FOR_ACCEPTANCE = (
        'Приёмка недоступна для отгрузки с ID {} в статусе {}: '
        'допустимы только BOOKED, ACTIVE, OVERDUE и COMPLETED'
    )
    SHIPMENT_STATUS_FORBIDDEN = (
        'Операция запрещена для отгрузки с ID {} в статусе {} '
        '(shipment_status_forbidden)'
    )
    PROJECT_COMPLETION_BLOCKED = 'Нельзя завершить проект: есть незавершённые отгрузки'

    # Booking validation errors
    INCOMPLETE_BOOKING_DATA = 'Неполные данные бронирования'
    INVALID_EQUIPMENT_ID = 'Недопустимый ID оборудования: {}'
    INVALID_DATE_TYPE = 'Недопустимый тип даты: {}'
    BOOKING_CREATION_FAILED = 'Не удалось создать бронирование для оборудования {}: {}'


# Date related error messages
class DateErrorMessages:
    """Error messages related to dates and time."""

    INVALID_DATES = 'Дата начала должна быть раньше даты окончания'
    DATE_IN_PAST = 'Дата не может быть в прошлом'
    BOOKING_DURATION_TOO_SHORT = 'Минимальная длительность бронирования: {} дней'
    BOOKING_DURATION_TOO_LONG = 'Максимальная длительность бронирования: {} дней'


# Resource related error messages
class ResourceErrorMessages:
    """Error messages related to resources."""

    EQUIPMENT_NOT_FOUND = 'Оборудование с ID {} не найдено'
    EQUIPMENT_NOT_AVAILABLE = 'Оборудование с ID {} недоступно в указанный период'
    RESOURCE_CONFLICT = 'Ресурс {} уже используется'


# Transaction related error messages
class TransactionErrorMessages:
    """Error messages related to database transactions."""

    TRANSACTION_CLOSED = 'Транзакция закрыта'
    TRANSACTION_ROLLBACK = 'Транзакция отменена'
    TRANSACTION_CONFLICT = 'Конфликт транзакций'
