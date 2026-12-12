from app.domain.applications.admission import AdmissionLimits


def admission_limits(settings) -> AdmissionLimits:
    return AdmissionLimits(
        run_concurrency=settings.run_concurrency,
        workspace_concurrency=settings.run_workspace_concurrency,
        consumer_concurrency=settings.run_consumer_concurrency,
        queue_size=settings.run_queue_size,
        workspace_queue_size=settings.run_workspace_queue_size,
        wait_seconds=settings.run_queue_wait_seconds,
        model_concurrency=settings.model_concurrency,
        model_global_concurrency=settings.model_global_concurrency,
    )
