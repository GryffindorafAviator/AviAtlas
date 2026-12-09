"""Application failures translated into HTTP responses by the API layer."""
class ServiceError(Exception):
    pass

class InvalidInput(ServiceError):
    pass

class DocumentNotFound(ServiceError):
    pass

class DocumentNotReady(ServiceError):
    pass

class DocumentProcessingFailed(ServiceError):
    pass

class RetrievalUnavailable(ServiceError):
    pass

class GenerationUnavailable(ServiceError):
    pass

class GenerationFailed(ServiceError):
    pass

class DocumentBusy(ServiceError):
    pass


class CollectionNotFound(ServiceError):
    pass


class DuplicateDocument(ServiceError):
    pass


class ConversationNotFound(ServiceError):
    pass


class ConversationBusy(ServiceError):
    pass


class ChunkNotFound(ServiceError):
    pass


class CorrectionNotFound(ServiceError):
    pass


class TaskNotFound(ServiceError):
    pass


class AcquisitionFailed(ServiceError):
    pass


class AcquisitionTimeout(ServiceError):
    pass


class ResourceTooLarge(ServiceError):
    pass


class AcquisitionBusy(ServiceError):
    pass


class ResourceExpired(ServiceError):
    pass


class NoteNotFound(ServiceError):
    pass


class IntegrationNotFound(ServiceError):
    pass


class IntegrationUnavailable(ServiceError):
    """The server is not configured, cannot start, or does not provide the tool."""


class IntegrationFailed(ServiceError):
    """The external service rejected or failed a call."""


class IntegrationTimeout(ServiceError):
    pass


class ToolNotAllowed(ServiceError):
    pass


class ConfirmationRequired(ServiceError):
    """A write to an external service needs explicit confirmation."""


class ExportChanged(ServiceError):
    """The content differs from the preview the user confirmed."""
