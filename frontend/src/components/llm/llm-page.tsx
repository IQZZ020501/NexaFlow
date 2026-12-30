import * as React from "react"
import dynamic from "next/dynamic"
import { LazyModelIcon } from "./lazy-model-icon"
import {
  BrainCircuitIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  FolderInputIcon,
  LoaderCircleIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UserRoundIcon,
  UsersRoundIcon,
} from "lucide-react"
import { formatDateTime, getMembershipRole } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { FilterDropdown } from "@/components/app/filter-dropdown"
import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { PageLoading } from "@/components/app/page-loading"
import {
  ResourceBulkMoveBar,
  toggleResourceSelection,
} from "@/components/resource-folders/resource-bulk-move-bar"
import { ResourceFolderLayout } from "@/components/resource-folders/resource-folder-layout"
import {
  ResourceFolderSidebar,
  ResourceMoveDialog,
  type ResourceMoveTarget,
} from "@/components/resource-folders/resource-folder-controls"
import {
  ResourceSearchInput,
  ResourceSortDropdown,
} from "@/components/resource-folders/resource-list-filters"
import type { ResourceSortKey } from "@/lib/resource-sort"
import { canKeepSnapshot, refreshCards, useResourcePage } from "@/components/resource-folders/resource-page-cache"
import { useResourceFolders } from "@/components/resource-folders/use-resource-folders"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { IconButton } from "@/components/ui/icon-button"
import { CardMoreMenu } from "@/components/ui/card-more-menu"
import {
  ResourceCard,
  ResourceCardActions,
  ResourceCardFooter,
  ResourceCardMeta,
  ResourceCardHeader,
  ResourceCardSpecs,
  ResourceCardTitle,
  resourceCardGridClass,
} from "@/components/ui/resource-card"
import { Spec } from "@/components/ui/spec"
import {
  createRegisteredModel,
  deleteRegisteredModel,
  getModelProviderForm,
  listModelProviderBaseModels,
  listModelProviderCatalog,
  listRegisteredModels,
  updateRegisteredModel,
} from "@/lib/api/llm"
import type {
  BaseModelOption,
  ModelCredentialField,
  ModelProviderCatalog,
  ModelVisibility,
  RegisteredModel,
} from "@/lib/api/llm"
import { languageLocales, type TFunction, type TranslationKey } from "@/i18n"
import { CARD_BATCH_SIZE, useFilteredCardScroll } from "@/lib/use-infinite-scroll"
import { cn } from "@/lib/utils"

const MODEL_TYPE_LABELS: Record<string, TranslationKey> = {
  LLM: "大语言模型",
  VISION: "视觉模型",
  EMBEDDING: "向量模型",
  RERANKER: "重排模型",
  IMAGE: "生图模型",
  STT: "语音转文字",
}

const CREDENTIAL_FIELD_LABELS: Record<string, TranslationKey> = {
  api_base: "API URL",
  api_key: "API Key",
  app_id: "应用 ID",
  api_secret: "API Secret",
  secret_id: "SecretId",
  secret_key: "SecretKey",
  api_version: "API Version",
  azure_endpoint: "API URL",
  region_name: "AWS Region",
  endpoint_url: "Endpoint URL",
  aws_access_key_id: "AWS Access Key ID",
  aws_secret_access_key: "AWS Secret Access Key",
  aws_session_token: "AWS Session Token",
}

const PROVIDER_DISPLAY_ORDER = [
  "aliyun_bai_lian_model_provider",
  "model_anthropic_provider",
  "model_aws_bedrock_provider",
  "model_azure_provider",
  "model_deepseek_provider",
  "model_docker_ai_provider",
  "model_gemini_provider",
  "model_kimi_provider",
  "model_local_provider",
  "model_ollama_provider",
  "model_openai_provider",
  "model_regolo_provider",
  "model_siliconflow_provider",
  "model_tencent_cloud_provider",
  "model_tencent_provider",
  "model_vllm_provider",
  "model_volcanic_engine_provider",
  "model_wenxin_provider",
  "model_xf_provider",
  "model_xinference_provider",
  "model_zhipu_provider",
  "model_custom_provider",
]

// Brand icons from @lobehub/icons live in a separate dynamic chunk so the
// models page keeps its initial bundle lean and free of eager sprite loads.
const PROVIDER_BRAND_ICON_IDS = new Set([
  "aliyun_bai_lian_model_provider",
  "model_anthropic_provider",
  "model_aws_bedrock_provider",
  "model_azure_provider",
  "model_deepseek_provider",
  "model_gemini_provider",
  "model_kimi_provider",
  "model_ollama_provider",
  "model_openai_provider",
  "model_tencent_cloud_provider",
  "model_tencent_provider",
  "model_vllm_provider",
  "model_volcanic_engine_provider",
  "model_wenxin_provider",
  "model_xf_provider",
  "model_xinference_provider",
  "model_zhipu_provider",
])

const LazyProviderBrandIcon = dynamic(() => import("./provider-brand-icon"), {
  ssr: false,
})

type ModelForm = {
  visibility: ModelVisibility
  id: string | null
  name: string
  provider: string
  provider_type: string
  model_type: string
  model_name: string
  image_inputs: boolean | null
  context_window_tokens: string
  credential: Record<string, string>
  credential_hints: Record<string, string>
  request_params_json: string
  rpm: string
  tpm: string
  status: string
}

const DEFAULT_LLM_REQUEST_PARAMS = "{}"

const EMPTY_MODEL_FORM: ModelForm = {
  visibility: "personal",
  id: null,
  name: "",
  provider: "",
  provider_type: "openai_compatible",
  model_type: "LLM",
  model_name: "",
  image_inputs: null,
  context_window_tokens: "",
  credential: {},
  credential_hints: {},
  request_params_json: DEFAULT_LLM_REQUEST_PARAMS,
  rpm: "",
  tpm: "",
  status: "active",
}

function matchesModelConnection(
  form: ModelForm,
  model: RegisteredModel,
  fields: ModelCredentialField[]
) {
  return (
    form.provider === model.provider &&
    form.provider_type === model.provider_type &&
    form.model_type === model.model_type &&
    form.model_name === model.model_name &&
    fields.every(({ field, input_type, default_value }) =>
      input_type === "PasswordInput"
        ? !form.credential[field]?.trim()
        : form.credential[field] ===
          (model.credential[field] ?? String(default_value ?? ""))
    )
  )
}

// Display name and context window changes don't need a provider test.
function modelSettingsPatch(form: ModelForm, model: RegisteredModel) {
  const trimmedName = form.name.trim()
  const renamed = trimmedName !== model.name
  const contextChanged =
    form.model_type === "LLM" &&
    form.context_window_tokens !== String(model.context_window_tokens ?? "")
  if (!trimmedName || (!renamed && !contextChanged)) return null
  if (
    form.status !== model.status ||
    form.image_inputs !== (model.image_inputs ?? null) ||
    form.rpm !== String(model.rate_limits?.rpm ?? "") ||
    form.tpm !== String(model.rate_limits?.tpm ?? "") ||
    form.request_params_json !==
      JSON.stringify(model.request_params ?? {}, null, 2)
  ) {
    return null
  }
  return {
    ...(renamed ? { name: trimmedName } : {}),
    ...(contextChanged
      ? { context_window_tokens: contextWindowTokens(form) }
      : {}),
  }
}

function contextWindowTokens(form: ModelForm) {
  return form.context_window_tokens ? Number(form.context_window_tokens) : null
}

/**
 * Manages workspace-registered language models, including browsing, searching, creating, editing, and deleting models.
 */
export function LlmPage() {
  const { language, t } = useLanguage()
  const { getToken, isAuthenticated, me, selectedWorkspaceId, notify } = useSession()
  const token = isAuthenticated ? getToken : null
  const pageCache = useResourcePage("model")
  const cached = pageCache.initial
  const resourceFolders = useResourceFolders("model", cached)
  const { isInSelectedFolder } = resourceFolders
  const [confirmAction, confirmDialog] = useConfirmDialog()

  const [providerCatalog, setProviderCatalog] = React.useState<
    ModelProviderCatalog[]
  >(cached?.providers ?? [])
  const [models, setModels] = React.useState<RegisteredModel[]>(cached?.items ?? [])
  const [modelsHasMore, setModelsHasMore] = React.useState(cached?.hasMore ?? false)
  const [modelsError, setModelsError] = React.useState<string | null>(null)
  const [isModelsLoadingMore, setIsModelsLoadingMore] = React.useState(false)
  const modelsLoadingRef = React.useRef(false)
  const modelsRequestId = React.useRef(0)
  const [baseModels, setBaseModels] = React.useState<BaseModelOption[]>([])
  const [credentialFields, setCredentialFields] = React.useState<
    ModelCredentialField[]
  >([])
  const [selectedProvider, setSelectedProvider] = React.useState(cached?.provider ?? "")
  const [visibilityFilter, setVisibilityFilter] = React.useState<
    "all" | ModelVisibility
  >(cached?.visibility ?? "all")
  const [search, setSearch] = React.useState(cached?.search ?? "")
  const [modelSortKey, setModelSortKey] =
    React.useState<ResourceSortKey>(cached?.sort ?? "updated_at")
  const [moveTarget, setMoveTarget] = React.useState<ResourceMoveTarget>(null)
  const [selectedModelIds, setSelectedModelIds] = React.useState<string[]>([])
  const [isBatchManaging, setIsBatchManaging] = React.useState(false)
  const [modelForm, setModelForm] = React.useState<ModelForm>(EMPTY_MODEL_FORM)
  const [isCatalogLoading, setIsCatalogLoading] = React.useState(false)
  const [isModelsLoading, setIsModelsLoading] = React.useState(
    Boolean(token && selectedWorkspaceId)
  )
  const [isBaseModelsLoading, setIsBaseModelsLoading] = React.useState(false)
  const [isCredentialFieldsLoading, setIsCredentialFieldsLoading] =
    React.useState(false)
  const [isSaving, setIsSaving] = React.useState(false)
  const [saveError, setSaveError] = React.useState<string | null>(null)
  const [isDialogOpen, setIsDialogOpen] = React.useState(false)
  const [isProviderPickerOpen, setIsProviderPickerOpen] = React.useState(false)
  const credentialRequestId = React.useRef(0)
  const baseModelRequestId = React.useRef(0)

  const workspaceRole = getMembershipRole(me, selectedWorkspaceId)
  const canCreateShared = workspaceRole === "admin"
  const editingModel = modelForm.id && models.find((model) => model.id === modelForm.id)
  const originalConnection =
    editingModel &&
    matchesModelConnection(modelForm, editingModel, credentialFields)
      ? editingModel
      : null
  const detectedWindow = originalConnection?.meta?.detected_context_window_tokens
  const settingsPatch = originalConnection
    ? modelSettingsPatch(modelForm, originalConnection)
    : null
  const settingsChange = settingsPatch
    ? "context_window_tokens" in settingsPatch
      ? "context"
      : "rename"
    : null

  const reportError = React.useCallback(
    (error: unknown) => {
      const message = getErrorMessage(error, t)
      notify("error", message)
      return message
    },
    [notify, t]
  )

  const loadProviderCatalog = React.useCallback(async () => {
    if (!token) {
      setProviderCatalog([])
      return
    }
    setIsCatalogLoading(true)
    try {
      const catalog = await listModelProviderCatalog(token)
      setProviderCatalog(
        catalog.toSorted(
          (left, right) =>
            providerDisplayIndex(left.provider) -
            providerDisplayIndex(right.provider)
        )
      )
    } catch (error) {
      setProviderCatalog([])
      reportError(error)
    } finally {
      setIsCatalogLoading(false)
    }
  }, [reportError, token])

  const queryKey = JSON.stringify([resourceFolders.selectedFolderId, modelSortKey, visibilityFilter])
  const [loadedQuery, setLoadedQuery] = React.useState(cached ? queryKey : null)

  React.useLayoutEffect(() => {
    if (!selectedWorkspaceId || modelsError || loadedQuery !== queryKey) return
    pageCache.save({
      items: models, hasMore: modelsHasMore, providers: providerCatalog,
      provider: selectedProvider, visibility: visibilityFilter,
      search, sort: modelSortKey,
      folders: resourceFolders.folders, selectedFolderId: resourceFolders.selectedFolderId,
    })
  })

  const loadModels = React.useCallback(async () => {
    const requestId = ++modelsRequestId.current
    setModelsError(null)
    setIsModelsLoadingMore(false)
    const previous = pageCache.read()
    const sameQuery = previous && previous.selectedFolderId === resourceFolders.selectedFolderId &&
      previous.sort === modelSortKey && previous.visibility === visibilityFilter
    if (!sameQuery) setModelsHasMore(false)
    if (!token) {
      setModels([])
      return
    }

    if (!selectedWorkspaceId) {
      setModels([])
      return
    }

    setIsModelsLoading(true)
    modelsLoadingRef.current = true
    try {
      const { items, hasMore } = await refreshCards(
        sameQuery ? previous.items.length : 0,
        (options) => listRegisteredModels(token, selectedWorkspaceId, {
          ...options,
          folderId: resourceFolders.selectedFolderId ?? undefined,
          sort: modelSortKey,
          visibility: visibilityFilter === "all" ? undefined : visibilityFilter,
        }),
        () => requestId === modelsRequestId.current
      )
      if (requestId !== modelsRequestId.current) return
      if (sameQuery && previous.items !== pageCache.read()?.items) return
      setModels(items)
      setLoadedQuery(queryKey)
      setModelsHasMore(hasMore)
    } catch (error) {
      if (requestId !== modelsRequestId.current) return
      if (sameQuery && canKeepSnapshot(error)) {
        reportError(error)
        return
      }
      pageCache.clear()
      setLoadedQuery(null)
      setModels([])
      setModelsError(reportError(error))
    } finally {
      if (requestId === modelsRequestId.current) {
        modelsLoadingRef.current = false
        setIsModelsLoading(false)
      }
    }
  }, [
    pageCache,
    queryKey,
    visibilityFilter,
    modelSortKey,
    reportError,
    resourceFolders.selectedFolderId,
    selectedWorkspaceId,
    token,
  ])

  const loadMoreModels = React.useCallback(async () => {
    if (!token || !selectedWorkspaceId) {
      return
    }
    if (modelsLoadingRef.current || !modelsHasMore) {
      return
    }
    modelsLoadingRef.current = true
    const requestId = modelsRequestId.current
    setIsModelsLoadingMore(true)
    try {
      const batch = await listRegisteredModels(token, selectedWorkspaceId, {
        limit: CARD_BATCH_SIZE,
        offset: models.length,
        folderId: resourceFolders.selectedFolderId ?? undefined,
        sort: modelSortKey,
        visibility: visibilityFilter === "all" ? undefined : visibilityFilter,
      })
      if (requestId !== modelsRequestId.current) return
      setModels((current) => [...current, ...batch])
      setModelsHasMore(batch.length === CARD_BATCH_SIZE)
    } catch (error) {
      if (requestId === modelsRequestId.current) reportError(error)
    } finally {
      if (requestId === modelsRequestId.current) {
        modelsLoadingRef.current = false
        setIsModelsLoadingMore(false)
      }
    }
  }, [
    visibilityFilter,
    modelSortKey,
    models.length,
    modelsHasMore,
    reportError,
    resourceFolders.selectedFolderId,
    selectedWorkspaceId,
    token,
  ])

  const loadBaseModels = React.useCallback(
    async (provider: string, modelType: string) => {
      const requestId = ++baseModelRequestId.current
      setBaseModels([])
      if (!provider || !modelType || !token) {
        setIsBaseModelsLoading(false)
        return []
      }

      setIsBaseModelsLoading(true)
      try {
        const models = await listModelProviderBaseModels(
          token,
          provider,
          modelType
        )
        if (requestId !== baseModelRequestId.current) {
          return []
        }
        setBaseModels(models)
        return models
      } catch (error) {
        if (requestId !== baseModelRequestId.current) {
          return []
        }
        setBaseModels([])
        reportError(error)
        return []
      } finally {
        if (requestId === baseModelRequestId.current) {
          setIsBaseModelsLoading(false)
        }
      }
    },
    [reportError, token]
  )

  const loadCredentialFields = React.useCallback(
    async (
      provider: string,
      sourceCredential: Record<string, unknown> = {},
      modelType?: string
    ) => {
      const requestId = ++credentialRequestId.current
      if (!provider || !token) {
        setCredentialFields([])
        setIsCredentialFieldsLoading(false)
        return
      }

      setIsCredentialFieldsLoading(true)
      try {
        const fields = await getModelProviderForm(
          token,
          provider,
          modelType === "STT" || modelType === "IMAGE" ? modelType : undefined
        )
        if (requestId !== credentialRequestId.current) {
          return
        }
        setCredentialFields(fields)
        setModelForm((current) => {
          if (current.provider !== provider) {
            return current
          }
          const credential: Record<string, string> = {}
          const credentialHints: Record<string, string> = {}
          for (const field of fields) {
            const sourceValue = sourceCredential[field.field]
            if (field.input_type === "PasswordInput") {
              credential[field.field] = ""
              if (typeof sourceValue === "string" && sourceValue) {
                credentialHints[field.field] = sourceValue
              }
            } else {
              credential[field.field] =
                typeof sourceValue === "string"
                  ? sourceValue
                  : String(field.default_value ?? "")
            }
          }
          return {
            ...current,
            credential,
            credential_hints: credentialHints,
          }
        })
      } catch (error) {
        if (requestId !== credentialRequestId.current) {
          return
        }
        setCredentialFields([])
        reportError(error)
      } finally {
        if (requestId === credentialRequestId.current) {
          setIsCredentialFieldsLoading(false)
        }
      }
    },
    [reportError, token]
  )

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void loadProviderCatalog()
  }, [loadProviderCatalog])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void loadModels()
    return () => {
      modelsRequestId.current += 1
    }
  }, [loadModels])

  const visibleModels = React.useMemo(() => {
    const query = search.trim().toLowerCase()
    return models.filter((model) => {
      if (visibilityFilter !== "all" && model.visibility !== visibilityFilter)
        return false
      if (!isInSelectedFolder(model.folder_id)) {
        return false
      }
      if (selectedProvider && model.provider !== selectedProvider) {
        return false
      }
      if (!query) {
        return true
      }
      return [
        model.name,
        model.model_name,
        providerLabel(providerCatalog, model.provider),
        model.api_base,
      ]
        .join(" ")
        .toLowerCase()
        .includes(query)
    })
  }, [
    models,
    providerCatalog,
    isInSelectedFolder,
    search,
    selectedProvider,
    visibilityFilter,
  ])
  const modelsListEndRef = useFilteredCardScroll(
    loadMoreModels,
    models.length,
    visibleModels.length,
    modelsHasMore && !isModelsLoading
  )
  const movableModelIds = visibleModels
    .filter((model) => model.can_manage)
    .map((model) => model.id)

  if (!token || !me) {
    return null
  }

  function formForProvider(
    provider: ModelProviderCatalog | undefined
  ): ModelForm {
    if (!provider) {
      return EMPTY_MODEL_FORM
    }

    return {
      ...EMPTY_MODEL_FORM,
      visibility:
        visibilityFilter === "workspace" && canCreateShared
          ? "workspace"
          : "personal",
      provider: provider.provider,
      provider_type: provider.provider_type,
      model_type: provider.model_types[0] ?? "LLM",
    }
  }

  function openCreateModel() {
    setIsProviderPickerOpen(true)
  }

  function openCreateModelForProvider(providerCode: string) {
    const provider = providerCatalog.find(
      (item) => item.provider === providerCode
    )
    const nextForm = formForProvider(provider)
    setModelForm(nextForm)
    setBaseModels([])
    setCredentialFields([])
    setIsProviderPickerOpen(false)
    setIsDialogOpen(true)
    void loadBaseModels(nextForm.provider, nextForm.model_type)
    void loadCredentialFields(nextForm.provider, {}, nextForm.model_type)
  }

  function openEditModel(model: RegisteredModel, provider?: ModelProviderCatalog) {
    // Disabled models can outlive a provider's support for speech input.
    const needsProvider =
      model.status === "disabled" &&
      model.model_type === "STT" &&
      provider?.model_types.includes("STT") === false
    const providerCode = needsProvider ? "" : model.provider
    setModelForm({
      id: model.id,
      visibility: model.visibility,
      name: model.name,
      provider: model.provider,
      provider_type: model.provider_type,
      model_type: model.model_type,
      model_name: model.model_name,
      image_inputs: model.image_inputs ?? null,
      context_window_tokens: String(model.context_window_tokens ?? ""),
      credential: {},
      credential_hints: {},
      request_params_json: JSON.stringify(model.request_params ?? {}, null, 2),
      rpm: model.rate_limits?.rpm?.toString() ?? "",
      tpm: model.rate_limits?.tpm?.toString() ?? "",
      status: model.status,
    })
    setCredentialFields([])
    setIsProviderPickerOpen(false)
    setIsDialogOpen(true)
    void loadBaseModels(providerCode, model.model_type)
    void loadCredentialFields(providerCode, model.credential, model.model_type)
  }

  function selectProvider(providerCode: string) {
    if (providerCode === modelForm.provider) return
    setSaveError(null)
    const provider = providerCatalog.find(
      (item) => item.provider === providerCode
    )
    const modelType =
      modelForm.id && provider?.model_types.includes(modelForm.model_type)
        ? modelForm.model_type
        : provider?.model_types[0] ?? "LLM"
    setModelForm((current) => ({
      ...current,
      name: current.id ? current.name : "",
      provider: providerCode,
      provider_type: provider?.provider_type ?? "openai_compatible",
      model_type: modelType,
      model_name: "",
      image_inputs: null,
      context_window_tokens: "",
      credential: {},
      credential_hints: {},
      request_params_json:
        modelType === "LLM" || modelType === "VISION"
          ? DEFAULT_LLM_REQUEST_PARAMS
          : "{}",
    }))
    setCredentialFields([])
    void loadBaseModels(providerCode, modelType)
    void loadCredentialFields(providerCode, {}, modelType)
  }

  function selectModelType(modelType: string) {
    if (modelType === modelForm.model_type) return
    setSaveError(null)
    const providerCode = modelForm.provider
    const reloadCredentials = [modelType, modelForm.model_type].some(
      (type) => type === "STT" || type === "IMAGE"
    )
    if (reloadCredentials) {
      setCredentialFields([])
      void loadCredentialFields(providerCode, {}, modelType)
    }
    setModelForm((current) => ({
      ...current,
      ...(reloadCredentials ? { credential: {}, credential_hints: {} } : {}),
      name: current.id ? current.name : "",
      model_type: modelType,
      model_name: "",
      image_inputs: null,
      context_window_tokens: "",
      request_params_json:
        modelType === "LLM" || modelType === "VISION"
          ? DEFAULT_LLM_REQUEST_PARAMS
          : "{}",
    }))
    void loadBaseModels(providerCode, modelType)
  }

  async function handleModelSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSaving || !token || !selectedWorkspaceId) {
      return
    }
    setSaveError(null)

    const credential = Object.fromEntries(
      credentialFields.flatMap((field) => {
        const value = modelForm.credential[field.field] ?? ""
        return field.input_type === "PasswordInput" && !value.trim()
          ? []
          : [[field.field, value]]
      })
    )
    const requestParams: Record<string, unknown> = {}
    try {
      const parsed: unknown = JSON.parse(modelForm.request_params_json)
      if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
        throw new Error("not-object")
      }
      Object.assign(requestParams, parsed)
    } catch {
      notify("error", t("额外请求参数必须是有效的 JSON 对象。"))
      return
    }

    const payload = {
      visibility: modelForm.visibility,
      name: modelForm.name,
      provider: modelForm.provider,
      provider_type: modelForm.provider_type,
      model_type: modelForm.model_type,
      model_name: modelForm.model_name,
      credential,
      status: modelForm.status,
      request_params: requestParams,
      ...(modelForm.model_type === "LLM" ? {
        image_inputs: modelForm.image_inputs,
        context_window_tokens: contextWindowTokens(modelForm),
        rate_limits: {
          rpm: modelForm.rpm ? Number(modelForm.rpm) : null,
          tpm: modelForm.tpm ? Number(modelForm.tpm) : null,
        },
      } : {}),
    }

    setIsSaving(true)
    try {
      if (modelForm.id) {
        const model = await updateRegisteredModel(
          token,
          selectedWorkspaceId,
          modelForm.id,
          settingsPatch ?? payload
        )
        setModels((current) =>
          current.map((item) => (item.id === model.id ? model : item))
        )
        notify(
          "success",
          t(
            settingsChange === "rename"
              ? "模型已重命名"
              : settingsChange === "context"
              ? "模型设置已更新"
              : modelForm.model_type === "IMAGE"
              ? "生图模型已更新"
              : "模型测试通过，模型已更新"
          )
        )
      } else {
        const model = await createRegisteredModel(
          token,
          selectedWorkspaceId,
          payload
        )
        setModels((current) => [...current, model])
        notify(
          "success",
          t(
            modelForm.model_type === "IMAGE"
              ? "生图模型已添加"
              : "模型测试通过，模型已添加"
          )
        )
      }
      if (
        visibilityFilter !== "all" &&
        visibilityFilter !== modelForm.visibility
      ) {
        setVisibilityFilter(modelForm.visibility)
      }
      setIsDialogOpen(false)
      setIsProviderPickerOpen(false)
      setModelForm(EMPTY_MODEL_FORM)
      setBaseModels([])
      setCredentialFields([])
    } catch (error) {
      setSaveError(getErrorMessage(error, t))
    } finally {
      setIsSaving(false)
    }
  }

  async function handleDeleteModel(model: RegisteredModel) {
    if (!token || !selectedWorkspaceId) {
      return
    }
    if (
      !(await confirmAction({
        description: t("删除模型 {value}？", { value: model.name }),
        confirmLabel: t("删除"),
        destructive: true,
      }))
    ) {
      return
    }

    try {
      await deleteRegisteredModel(token, selectedWorkspaceId, model.id)
      setModels((current) => current.filter((item) => item.id !== model.id))
      setSelectedModelIds((current) =>
        current.filter((modelId) => modelId !== model.id)
      )
      notify("success", t("模型已删除"))
    } catch (error) {
      reportError(error)
    }
  }

  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold">{t("模型")}</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {t("管理自己的模型，或使用工作空间共享模型。")}
          </p>
        </div>
        {selectedWorkspaceId && (models.length > 0 || modelsError) ? (
          <Button type="button" className="shrink-0" onClick={openCreateModel}>
            <PlusIcon data-icon="inline-start" />
            {t("接入模型")}
          </Button>
        ) : null}
      </div>

      {!selectedWorkspaceId ? (
        <EmptyState
          icon={BrainCircuitIcon}
          title={t("未选择工作空间")}
          description={t("选择工作空间后管理可被应用和 Agent 调用的模型。")}
        />
      ) : (
        <ResourceFolderLayout
          panelRef={pageCache.panelRef}
          sidebar={
            <ResourceFolderSidebar
              state={resourceFolders}
              user={me.user}
              setResources={setModels}
            />
          }
        >
          <section className="rounded-lg border bg-background p-3 shadow-sm">
            <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between">
              <div className="grid min-w-0 grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                <ResourceSearchInput
                  className="col-span-full"
                  value={search}
                  onChange={setSearch}
                  placeholder={t("搜索模型、供应商或 API URL...")}
                />
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      className="col-span-full h-9 w-36 justify-between px-3 font-normal max-sm:w-full"
                    >
                      <span className="min-w-0 flex-1 truncate text-left">
                        {selectedProvider
                          ? providerLabel(providerCatalog, selectedProvider)
                          : t("全部供应商")}
                      </span>
                      <ChevronDownIcon data-icon="inline-end" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="max-h-72 w-(--radix-dropdown-menu-trigger-width) min-w-0 overflow-y-auto"
                  >
                    <DropdownMenuItem
                      className="justify-between"
                      onSelect={() => setSelectedProvider("")}
                    >
                      {t("全部供应商")}
                      {!selectedProvider ? (
                        <CircleCheckIcon className="text-primary" />
                      ) : null}
                    </DropdownMenuItem>
                    {providerCatalog.map((provider) => (
                      <DropdownMenuItem
                        key={provider.provider}
                        className="justify-between"
                        onSelect={() => setSelectedProvider(provider.provider)}
                      >
                        <span className="min-w-0 truncate">
                          {provider.name}
                        </span>
                        {selectedProvider === provider.provider ? (
                          <CircleCheckIcon className="text-primary" />
                        ) : null}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <FilterDropdown
                  ariaLabel={t("模型范围")}
                  value={visibilityFilter}
                  options={[
                    { value: "all", label: t("全部模型") },
                    { value: "personal", label: t("我的模型") },
                    { value: "workspace", label: t("工作空间共享") },
                  ]}
                  className="h-9 sm:w-40"
                  onChange={(value) => {
                    setVisibilityFilter(value as typeof visibilityFilter)
                    setSelectedModelIds([])
                    setIsBatchManaging(false)
                  }}
                />
                {selectedProvider || visibilityFilter !== "all" ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setSelectedProvider("")
                      setVisibilityFilter("all")
                      setSelectedModelIds([])
                      setIsBatchManaging(false)
                      setSearch("")
                    }}
                  >
                    {t("清除筛选")}
                  </Button>
                ) : null}
                <ResourceSortDropdown
                  value={modelSortKey}
                  onChange={setModelSortKey}
                />
                {isCatalogLoading && !cached ? (
                  <LoaderCircleIcon className="size-4 animate-spin self-center text-muted-foreground motion-reduce:animate-none max-sm:self-start" />
                ) : null}
              </div>
              <ResourceBulkMoveBar
                resourceIds={movableModelIds}
                selectedIds={selectedModelIds}
                isManaging={isBatchManaging}
                onSelectedIdsChange={setSelectedModelIds}
                onManagingChange={setIsBatchManaging}
                onMove={() => setMoveTarget("batch")}
              />
            </div>
          </section>

          <section>
            {isModelsLoading && loadedQuery !== queryKey ? (
              <PageLoading className="min-h-[280px]" />
            ) : modelsError ? (
              <div
                role="alert"
                className="flex min-h-[280px] flex-col items-center justify-center gap-3 rounded-lg border bg-background p-8 text-center text-sm text-muted-foreground shadow-sm"
              >
                <p className="max-w-full [overflow-wrap:anywhere]">{modelsError}</p>
                <Button type="button" variant="outline" onClick={loadModels}>
                  {t("重试")}
                </Button>
              </div>
            ) : visibleModels.length > 0 || modelsHasMore ? (
              <div className={resourceCardGridClass}>
                {visibleModels.map((model) => {
                  const provider = providerCatalog.find(
                    (item) => item.provider === model.provider
                  )
                  const selected = selectedModelIds.includes(model.id)

                  return (
                    <ResourceCard
                      key={model.id}
                      interactive={isBatchManaging && model.can_manage}
                      selected={selected}
                      pressed={
                        isBatchManaging && model.can_manage
                          ? selected
                          : undefined
                      }
                      onActivate={() =>
                        setSelectedModelIds((current) =>
                          toggleResourceSelection(current, model.id)
                        )
                      }
                    >
                      <ResourceCardHeader>
                        <div className="flex min-w-0 gap-3">
                          <ProviderIcon
                            provider={provider}
                            label={providerLabel(
                              providerCatalog,
                              model.provider
                            )}
                            frameClassName="size-9 rounded-lg"
                            imageClassName="max-h-6 max-w-6"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <ResourceCardTitle>
                                {model.name}
                              </ResourceCardTitle>
                              <StatusBadge status={model.status} />
                              <Badge variant="outline">
                                {modelTypeLabel(model.model_type, t)}
                              </Badge>
                            </div>
                            <p className="mt-1 flex items-center gap-1.5 truncate text-sm text-muted-foreground">
                              <span className="shrink-0">
                                {providerLabel(providerCatalog, model.provider)}
                              </span>
                              <span className="shrink-0">·</span>
                              <LazyModelIcon
                                model={model.model_name}
                                size={14}
                                type="color"
                                className="shrink-0"
                              />
                              <span className="truncate">
                                {model.model_name}
                              </span>
                            </p>
                            <ResourceCardMeta>
                              <span className="inline-flex items-center gap-1">
                                {model.visibility === "personal" ? (
                                  <UserRoundIcon
                                    aria-hidden="true"
                                    className="size-3.5"
                                  />
                                ) : (
                                  <UsersRoundIcon
                                    aria-hidden="true"
                                    className="size-3.5"
                                  />
                                )}
                                {t(
                                  model.visibility === "personal"
                                    ? "仅自己"
                                    : "工作空间共享"
                                )}
                              </span>
                              <span className="mx-1.5">·</span>
                              {t("更新时间")} ·{" "}
                              {formatDateTime(
                                model.updated_at,
                                languageLocales[language]
                              )}
                            </ResourceCardMeta>
                          </div>
                        </div>
                        {model.can_manage ? (
                          <ResourceCardActions>
                            {isBatchManaging ? (
                              <input
                                type="checkbox"
                                className="size-4 accent-primary"
                                aria-label={t("选择 {value}", {
                                  value: model.name,
                                })}
                                checked={selected}
                                onClick={(event) => event.stopPropagation()}
                                onChange={(event) =>
                                  setSelectedModelIds((current) =>
                                    event.target.checked
                                      ? [...current, model.id]
                                      : current.filter((id) => id !== model.id)
                                  )
                                }
                              />
                            ) : null}
                            <IconButton
                              label={t("编辑")}
                              onClick={(event) => {
                                event.stopPropagation()
                                openEditModel(model, provider)
                              }}
                            >
                              <PencilIcon className="size-4" />
                            </IconButton>
                            <CardMoreMenu label={t("更多")}>
                              <DropdownMenuItem
                                onSelect={() => setMoveTarget(model)}
                              >
                                <FolderInputIcon />
                                {t("移动到文件夹")}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() => void handleDeleteModel(model)}
                              >
                                <Trash2Icon />
                                {t("删除模型")}
                              </DropdownMenuItem>
                            </CardMoreMenu>
                          </ResourceCardActions>
                        ) : null}
                      </ResourceCardHeader>

                      <ResourceCardFooter>
                        <ResourceCardSpecs>
                          <Spec
                            label={t("连接地址")}
                            value={model.api_base || t("默认连接")}
                          />
                          <Spec
                            label={t("访问凭据")}
                            value={
                              model.api_key_hint ??
                              t(
                                model.provider_type === "bedrock"
                                  ? "环境凭据"
                                  : "无需密钥"
                              )
                            }
                          />
                        </ResourceCardSpecs>
                      </ResourceCardFooter>
                    </ResourceCard>
                  )
                })}
              </div>
            ) : models.length > 0 ? (
              <div className="rounded-lg border bg-background p-8 text-center text-sm text-muted-foreground shadow-sm">
                {t("没有匹配的模型")}
              </div>
            ) : (
              <EmptyState
                icon={BrainCircuitIcon}
                title={t(
                  visibilityFilter === "personal"
                    ? "还没有个人模型"
                    : visibilityFilter === "workspace"
                      ? "暂无工作空间共享模型"
                      : "还没有模型"
                )}
                description={t(
                  visibilityFilter === "workspace"
                    ? "管理员接入的共享模型会显示在这里，所有成员均可使用。"
                    : "接入自己的模型后，即可在应用中选择使用。"
                )}
                action={
                  selectedWorkspaceId ? (
                    <Button type="button" onClick={openCreateModel}>
                      <PlusIcon data-icon="inline-start" />
                      {t(
                        visibilityFilter === "workspace" && !canCreateShared
                          ? "接入个人模型"
                          : "接入模型"
                      )}
                    </Button>
                  ) : null
                }
              />
            )}
            <div
              key={models.length}
              ref={modelsListEndRef}
              className="flex min-h-12 items-center justify-center gap-2 py-3 text-sm text-muted-foreground"
            >
              {isModelsLoading ? null : isModelsLoadingMore ? (
                <>
                  <LoaderCircleIcon className="size-4 animate-spin" />
                  {t("正在加载")}
                </>
              ) : modelsHasMore ? (
                <Button type="button" variant="ghost" onClick={loadMoreModels}>
                  {t("加载更多")}
                </Button>
              ) : models.length > 0 ? (
                t("已加载全部")
              ) : null}
            </div>
          </section>
        </ResourceFolderLayout>
      )}

      <ResourceMoveDialog
        state={resourceFolders}
        setResources={setModels}
        target={moveTarget}
        selectedIds={selectedModelIds}
        movableIds={movableModelIds}
        onClose={() => setMoveTarget(null)}
        onBatchMoved={() => {
          setSelectedModelIds([])
          setIsBatchManaging(false)
        }}
      />

      <ProviderPickerDialog
        providers={providerCatalog}
        open={isProviderPickerOpen}
        isLoading={isCatalogLoading}
        onOpenChange={setIsProviderPickerOpen}
        onSelect={openCreateModelForProvider}
      />

      <ModelDialog
        form={modelForm}
        contextPlaceholder={
          !modelForm.context_window_tokens &&
          typeof detectedWindow === "number" &&
          Number.isSafeInteger(detectedWindow) &&
          detectedWindow > 0
            ? t("自动（{value} Token）", {
                value: detectedWindow.toLocaleString(languageLocales[language]),
              })
            : t("自动")
        }
        settingsChange={settingsChange}
        providerCatalog={providerCatalog}
        baseModels={baseModels}
        credentialFields={credentialFields}
        canCreateShared={canCreateShared}
        open={isDialogOpen}
        isSaving={isSaving}
        saveError={saveError}
        isBaseModelsLoading={isBaseModelsLoading}
        isCredentialFieldsLoading={isCredentialFieldsLoading}
        onOpenChange={(open) => {
          setSaveError(null)
          setIsDialogOpen(open)
        }}
        onFormChange={(form) => {
          setSaveError(null)
          setModelForm(form)
        }}
        onProviderChange={selectProvider}
        onModelTypeChange={selectModelType}
        onSubmit={handleModelSubmit}
      />
      {confirmDialog}
    </>
  )
}

/**
 * Displays available model providers and lets the user select one.
 *
 * @param providers - The available provider catalog entries
 * @param open - Whether the dialog is open
 * @param isLoading - Whether provider data is loading
 * @param onOpenChange - Called when the dialog open state changes
 * @param onSelect - Called with the selected provider identifier
 */
function ProviderPickerDialog({
  providers,
  open,
  isLoading,
  onOpenChange,
  onSelect,
}: {
  providers: ModelProviderCatalog[]
  open: boolean
  isLoading: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (provider: string) => void
}) {
  const { t } = useLanguage()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("选择供应商")}</DialogTitle>
          <DialogDescription>
            {t("选择后继续填写模型和凭据。")}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[56svh] overflow-auto pr-1">
          {isLoading ? (
            <div className="flex min-h-48 items-center justify-center">
              <LoaderCircleIcon className="size-5 animate-spin text-muted-foreground" />
            </div>
          ) : providers.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {providers.map((provider) => (
                <button
                  key={provider.provider}
                  type="button"
                  className="flex min-h-14 items-center gap-3 rounded-md border bg-background px-3 text-left shadow-sm transition hover:border-primary/50 hover:bg-muted/30 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  onClick={() => onSelect(provider.provider)}
                >
                  <ProviderIcon
                    provider={provider}
                    label={provider.name}
                    frameClassName="size-8"
                    imageClassName="max-h-6 max-w-6"
                  />
                  <span className="min-w-0 truncate text-sm font-semibold">
                    {provider.name}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="flex min-h-48 items-center justify-center text-sm text-muted-foreground">
              {t("暂无可用供应商")}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Renders a provider icon using a mapped brand icon, provider image, or label fallback.
 *
 * @param provider - Provider catalog data used to select the icon.
 * @param label - Text used for the fallback icon.
 * @param frameClassName - CSS classes applied to the icon frame.
 * @param imageClassName - CSS classes applied to the provider image.
 */
function ProviderIcon({
  provider,
  label,
  frameClassName,
  imageClassName,
}: {
  provider: ModelProviderCatalog | undefined
  label: string
  frameClassName: string
  imageClassName: string
}) {
  if (provider && PROVIDER_BRAND_ICON_IDS.has(provider.provider)) {
    return (
      <span
        className={cn(
          "flex shrink-0 items-center justify-center rounded-md border bg-white",
          frameClassName
        )}
      >
        <LazyProviderBrandIcon provider={provider.provider} />
      </span>
    )
  }

  if (provider?.icon) {
    return (
      <span
        className={cn(
          "flex shrink-0 items-center justify-center rounded-md border bg-white",
          frameClassName
        )}
      >
        {/* Local SVGs are already lightweight; next/image would add client bundle cost. */}
        {/* oxlint-disable-next-line nextjs/no-img-element */}
        <img
          src={provider.icon}
          alt=""
          width={24}
          height={24}
          className={`object-contain ${imageClassName}`}
          loading="lazy"
          decoding="async"
        />
      </span>
    )
  }

  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-md bg-muted text-xs font-semibold ${frameClassName}`}
    >
      {label.slice(0, 2)}
    </span>
  )
}

/**
 * Renders a form for creating or editing a registered model.
 *
 * @param form - The model configuration being edited or submitted
 * @param providerCatalog - Available providers and their supported model types
 * @param baseModels - Base models available for the selected provider
 * @param credentialFields - Credential fields required by the selected provider
 * @param open - Whether the dialog is visible
 * @param isSaving - Whether the form submission is in progress
 * @param isBaseModelsLoading - Whether base models are being loaded
 * @param isCredentialFieldsLoading - Whether credential fields are being loaded
 * @param onOpenChange - Handles changes to the dialog visibility
 * @param onFormChange - Updates the model form
 * @param onProviderChange - Selects a provider
 * @param onModelTypeChange - Selects a model type
 * @param onSubmit - Handles form submission
 */
function ModelDialog({
  form,
  contextPlaceholder,
  settingsChange,
  canCreateShared,
  providerCatalog,
  baseModels,
  credentialFields,
  open,
  isSaving,
  saveError,
  isBaseModelsLoading,
  isCredentialFieldsLoading,
  onOpenChange,
  onFormChange,
  onProviderChange,
  onModelTypeChange,
  onSubmit,
}: {
  form: ModelForm
  contextPlaceholder: string
  settingsChange: "rename" | "context" | null
  canCreateShared: boolean
  providerCatalog: ModelProviderCatalog[]
  baseModels: BaseModelOption[]
  credentialFields: ModelCredentialField[]
  open: boolean
  isSaving: boolean
  saveError: string | null
  isBaseModelsLoading: boolean
  isCredentialFieldsLoading: boolean
  onOpenChange: (open: boolean) => void
  onFormChange: (form: ModelForm) => void
  onProviderChange: (provider: string) => void
  onModelTypeChange: (modelType: string) => void
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void
}) {
  const { t } = useLanguage()
  const isEditing = Boolean(form.id)
  const selectedProvider = providerCatalog.find(
    (provider) => provider.provider === form.provider
  )
  const modelTypeOptions = selectedProvider?.model_types ?? ["LLM"]

  function changeBaseModel(name: string) {
    const resetContext =
      isEditing &&
      form.model_type === "LLM" &&
      form.model_name.trim() !== name.trim()
    onFormChange({
      ...form,
      model_name: name,
      ...(resetContext ? { context_window_tokens: "" } : {}),
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!isSaving) onOpenChange(nextOpen)
      }}
    >
      <DialogContent side="right">
        <DialogHeader>
          <DialogTitle>{t(isEditing ? "编辑模型" : "接入模型")}</DialogTitle>
          <DialogDescription>
            {settingsChange === "rename"
              ? t("仅修改名称不会发起模型测试。")
              : settingsChange === "context"
              ? t("仅修改上下文长度或名称不会发起模型测试。")
              : form.model_type === "STT"
              ? t("保存前会发送一小段静音测试转写，供应商可能计费。无需使用麦克风。")
              : form.model_type === "IMAGE"
              ? t(
                  "保存生图模型不会发起付费测试；Agent 首次调用时验证连接。Agent 未指定生图模型时，工作空间需要保持恰好一个启用的生图模型。"
                )
              : t("选择供应商和基础模型，填写连接参数；保存前会测试模型调用。")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit}>
          <FieldGroup inert={isSaving}>
            <fieldset
              className="min-w-0 space-y-2"
              disabled={isSaving}
              aria-describedby="model-visibility-description"
            >
              <legend className="mb-2 text-sm font-medium">
                {t("使用范围")}
              </legend>
              {!isEditing && canCreateShared ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {(
                    [
                      {
                        value: "personal",
                        label: t("仅自己"),
                        description: t("仅你可以查看、使用和管理。"),
                        Icon: UserRoundIcon,
                      },
                      {
                        value: "workspace",
                        label: t("工作空间共享"),
                        description: t("所有成员可使用，由管理员管理。"),
                        Icon: UsersRoundIcon,
                      },
                    ] as const
                  ).map(({ value, label, description, Icon }) => (
                    <label
                      key={value}
                      className={cn(
                        "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors",
                        form.visibility === value
                          ? "border-primary bg-primary/5"
                          : "hover:bg-muted/50"
                      )}
                    >
                      <input
                        type="radio"
                        name="model-visibility"
                        value={value}
                        checked={form.visibility === value}
                        onChange={() =>
                          onFormChange({ ...form, visibility: value })
                        }
                        className="mt-1 size-4 accent-primary"
                      />
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 text-sm font-medium">
                          <Icon aria-hidden="true" className="size-4" />
                          {label}
                        </span>
                        <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                          {description}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-2 text-sm">
                  {form.visibility === "personal" ? (
                    <UserRoundIcon
                      aria-hidden="true"
                      className="size-4 text-muted-foreground"
                    />
                  ) : (
                    <UsersRoundIcon
                      aria-hidden="true"
                      className="size-4 text-muted-foreground"
                    />
                  )}
                  {t(
                    form.visibility === "personal" ? "仅自己" : "工作空间共享"
                  )}
                </div>
              )}
              <FieldDescription id="model-visibility-description">
                {t(
                  isEditing
                    ? "使用范围创建后不可更改，如需其他范围请重新接入。"
                    : form.visibility === "personal"
                      ? "保存在当前工作空间，仅你可用。共享应用或发布到工作空间时，请使用工作空间共享模型。"
                      : "向当前工作空间的所有成员开放模型调用，API Key 始终加密保存。"
                )}
              </FieldDescription>
            </fieldset>

            <Field>
              <FieldLabel htmlFor="model-name">{t("名称")}</FieldLabel>
              <Input
                id="model-name"
                value={form.name}
                onChange={(event) =>
                  onFormChange({ ...form, name: event.target.value })
                }
                placeholder={t("模型名称")}
                maxLength={120}
                required
              />
              <FieldDescription>{t("应用内显示的模型名称。")}</FieldDescription>
            </Field>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="model-provider">{t("供应商")}</FieldLabel>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      id="model-provider"
                      type="button"
                      variant="outline"
                      className="h-9 w-full justify-between px-3 font-normal"
                      disabled={!providerCatalog.length}
                    >
                      <span className="min-w-0 flex-1 truncate text-left">
                        {selectedProvider?.name ?? t("选择供应商")}
                      </span>
                      <ChevronDownIcon data-icon="inline-end" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="max-h-72 w-(--radix-dropdown-menu-trigger-width) overflow-y-auto"
                  >
                    {providerCatalog.map((provider) => (
                      <DropdownMenuItem
                        key={provider.provider}
                        className="justify-between"
                        onSelect={() => onProviderChange(provider.provider)}
                      >
                        <span className="min-w-0 truncate">
                          {provider.name}
                        </span>
                        {provider.provider === form.provider ? (
                          <CircleCheckIcon className="text-primary" />
                        ) : null}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </Field>

              <Field>
                <FieldLabel htmlFor="model-type">{t("模型类型")}</FieldLabel>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      id="model-type"
                      type="button"
                      variant="outline"
                      className="h-9 w-full justify-between px-3 font-normal"
                      disabled={!modelTypeOptions.length}
                    >
                      <span className="min-w-0 flex-1 truncate text-left">
                        {modelTypeLabel(form.model_type, t)}
                      </span>
                      <ChevronDownIcon data-icon="inline-end" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="w-(--radix-dropdown-menu-trigger-width)"
                  >
                    {modelTypeOptions.map((modelType) => (
                      <DropdownMenuItem
                        key={modelType}
                        className="justify-between"
                        onSelect={() => onModelTypeChange(modelType)}
                      >
                        {modelTypeLabel(modelType, t)}
                        {modelType === form.model_type ? (
                          <CircleCheckIcon className="text-primary" />
                        ) : null}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </Field>
            </div>

            <Field>
              <FieldLabel htmlFor="base-model">{t("基础模型")}</FieldLabel>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <Input
                  id="base-model"
                  value={form.model_name}
                  onChange={(event) => changeBaseModel(event.target.value)}
                  placeholder={t("输入模型名")}
                  maxLength={160}
                  required
                />
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-lg"
                      aria-label={t("基础模型")}
                      title={t("基础模型")}
                      disabled={!baseModels.length}
                    >
                      <ChevronDownIcon />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="max-h-72 w-72 overflow-y-auto"
                  >
                    {baseModels.map((model) => (
                      <DropdownMenuItem
                        key={model.name}
                        className="justify-between"
                        onSelect={() => changeBaseModel(model.name)}
                      >
                        <span className="truncate">{model.name}</span>
                        {model.name === form.model_name ? (
                          <CircleCheckIcon className="text-primary" />
                        ) : null}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <FieldDescription>
                {isBaseModelsLoading
                  ? t("正在加载基础模型...")
                  : form.model_type === "IMAGE"
                    ? t(form.provider === "model_azure_provider"
                      ? "填写已部署的 GPT Image 模型的部署名称。"
                      : "优先选择列表中的生图模型。自建服务请填写已部署的模型名。")
                  : form.model_type === "STT"
                    ? t(selectedProvider?.model_types.includes("STT") === false
                      ? "此供应商不支持录音转写，请更换供应商。"
                      : form.provider === "model_azure_provider" ? "填写语音识别模型的部署名称。"
                      : form.provider === "model_volcanic_engine_provider" ? "填写已开通的语音资源 ID，使用新版语音控制台的 API Key。"
                      : form.provider === "model_wenxin_provider" ? "填写短语音识别的 dev_pid 和语音服务的 API Key。"
                      : form.provider === "aliyun_bai_lian_model_provider" ? "选择通义千问语音识别模型，API URL 请使用对应地域的兼容地址。"
                      : "需要支持 OpenAI 兼容的音频转写接口。")
                    : t("可以从列表选择，也可以直接输入未列出的模型名。")}
              </FieldDescription>
            </Field>

            {form.model_type === "LLM" ? (
              <Field>
                <FieldLabel htmlFor="model-context-window">
                  {t("上下文长度")}
                </FieldLabel>
                <Input
                  id="model-context-window"
                  type="number"
                  min={4096}
                  max={2_000_000}
                  step={1}
                  value={form.context_window_tokens}
                  placeholder={contextPlaceholder}
                  aria-describedby="model-context-window-description"
                  onChange={(event) =>
                    onFormChange({
                      ...form,
                      context_window_tokens: event.target.value,
                    })
                  }
                />
                <FieldDescription id="model-context-window-description">
                  {t(
                    "留空自动识别。无法获取或识别时，Agent 默认使用 65,536 Token。接入第三方服务时，可按实际限制填写 4,096–2,000,000。"
                  )}
                </FieldDescription>
              </Field>
            ) : null}

            {form.model_type === "LLM" ? (
              <Field>
                <FieldLabel htmlFor="model-image-inputs">
                  {t("图片输入")}
                </FieldLabel>
                <FilterDropdown
                  id="model-image-inputs"
                  ariaLabel={t("图片输入")}
                  className="h-9 px-3"
                  disabled={isSaving}
                  modal={false}
                  value={String(form.image_inputs ?? "auto")}
                  options={[
                    { value: "auto", label: t("自动") },
                    { value: "true", label: t("支持") },
                    { value: "false", label: t("不支持") },
                  ]}
                  onChange={(value) =>
                    onFormChange({
                      ...form,
                      image_inputs: value === "auto" ? null : value === "true",
                    })
                  }
                />
              </Field>
            ) : null}

            {isCredentialFieldsLoading ? (
              <div className="flex h-20 items-center justify-center">
                <LoaderCircleIcon
                  className="size-4 animate-spin text-muted-foreground"
                  aria-label={t("正在加载连接配置...")}
                />
              </div>
            ) : (
              credentialFields.map((field) => {
                const isSecret = field.input_type === "PasswordInput"
                const hint = form.credential_hints[field.field]
                const labelKey =
                  CREDENTIAL_FIELD_LABELS[field.field] ?? "访问凭据"
                return (
                  <Field key={field.field}>
                    <FieldLabel htmlFor={`credential-${field.field}`}>
                      {t(labelKey)}
                    </FieldLabel>
                    <Input
                      id={`credential-${field.field}`}
                      type={isSecret ? "password" : "text"}
                      value={form.credential[field.field] ?? ""}
                      onChange={(event) =>
                        onFormChange({
                          ...form,
                          credential: {
                            ...form.credential,
                            [field.field]: event.target.value,
                          },
                        })
                      }
                      placeholder={
                        isSecret && isEditing && hint
                          ? t("留空则保留当前凭据")
                          : String(field.default_value ?? "")
                      }
                      required={field.required && !(isSecret && Boolean(hint))}
                    />
                    {isSecret ? (
                      <FieldDescription>
                        {isEditing && hint
                          ? t("当前凭据：{value}", { value: hint })
                          : t("保存后只显示脱敏尾号，不会返回明文。")}
                      </FieldDescription>
                    ) : null}
                  </Field>
                )
              })
            )}

            {form.model_type === "LLM" ||
            form.model_type === "VISION" ||
            form.model_type === "IMAGE" ? (
              <Field>
                <FieldLabel htmlFor="model-request-params">
                  {t("额外请求参数")}
                </FieldLabel>
                <textarea
                  id="model-request-params"
                  value={form.request_params_json}
                  onChange={(event) =>
                    onFormChange({
                      ...form,
                      request_params_json: event.target.value,
                    })
                  }
                  className="min-h-32 w-full resize-y rounded-md border bg-background px-3 py-2 font-mono text-xs leading-5 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  spellCheck={false}
                  aria-describedby="model-request-params-description"
                />
                <FieldDescription id="model-request-params-description">
                  {t(
                    "以 JSON 对象传入模型接口参数；供应商扩展参数可放在 extra_body 中。"
                  )}
                </FieldDescription>
              </Field>
            ) : null}

            {form.model_type === "LLM" ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="model-rpm">{t("每分钟请求上限")}</FieldLabel>
                  <Input
                    id="model-rpm"
                    type="number"
                    min={1}
                    max={1_000_000}
                    value={form.rpm}
                    placeholder={t("不限制")}
                    onChange={(event) => onFormChange({ ...form, rpm: event.target.value })}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="model-tpm">{t("每分钟 Token 上限")}</FieldLabel>
                  <Input
                    id="model-tpm"
                    type="number"
                    min={1}
                    max={1_000_000_000_000}
                    value={form.tpm}
                    placeholder={t("不限制")}
                    onChange={(event) => onFormChange({ ...form, tpm: event.target.value })}
                  />
                </Field>
              </div>
            ) : null}

            {isEditing ? (
              <Field>
                <FieldLabel htmlFor="model-status">{t("状态")}</FieldLabel>
                <FilterDropdown
                  id="model-status"
                  ariaLabel={t("状态")}
                  className="h-9 px-3"
                  modal={false}
                  value={form.status}
                  options={[
                    { value: "active", label: t("已启用") },
                    { value: "disabled", label: t("已停用") },
                  ]}
                  onChange={(status) => onFormChange({ ...form, status })}
                />
              </Field>
            ) : null}
          </FieldGroup>

          {saveError ? (
            <p role="alert" className="pt-4 text-sm text-destructive [overflow-wrap:anywhere]">
              {saveError}
            </p>
          ) : !settingsChange && form.model_type !== "IMAGE" ? (
            <FieldDescription
              className="pt-4"
              role={isSaving ? "status" : undefined}
            >
              {t(
                isSaving
                  ? "正在测试模型连接；测试完成或超时前请保持此窗口打开。"
                  : "连接测试受系统超时限制；只有测试通过后才会保存模型。"
              )}
            </FieldDescription>
          ) : null}

          <DialogFooter className="pt-5">
            <Button
              type="button"
              variant="outline"
              disabled={isSaving}
              onClick={() => onOpenChange(false)}
            >
              {t("取消")}
            </Button>
            <Button type="submit" disabled={isSaving || isCredentialFieldsLoading || (!settingsChange && (form.model_type === "STT" || form.model_type === "IMAGE") && !credentialFields.length)} aria-busy={isSaving}>
              {isSaving ? (
                <LoaderCircleIcon
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : null}
              {isSaving
                ? t(settingsChange || form.model_type === "IMAGE" ? "保存中" : "测试并保存中...")
                : isEditing
                  ? t("保存")
                  : t("接入模型")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Renders a centered empty-state message with an icon and optional action.
 *
 * @param icon - The icon component displayed above the message
 * @param title - The empty-state heading
 * @param description - The explanatory text
 * @param action - Optional content displayed below the description
 */
function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: typeof BrainCircuitIcon
  title: string
  description: string
  action?: React.ReactNode
}) {
  return (
    <div className="flex min-h-[260px] flex-col items-center justify-center gap-4 text-center">
      <span className="flex size-12 items-center justify-center rounded-lg bg-muted">
        <Icon className="size-5 text-muted-foreground" />
      </span>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold">{title}</p>
        <p className="max-w-md text-sm leading-6 text-muted-foreground">
          {description}
        </p>
      </div>
      {action}
    </div>
  )
}

/**
 * Displays an enabled or disabled badge for a model status.
 *
 * @param status - The model status; `active` indicates that the model is enabled.
 * @returns A status badge with the corresponding label and visual variant.
 */
function StatusBadge({ status }: { status: string }) {
  const { t } = useLanguage()
  return (
    <Badge variant={status === "active" ? "secondary" : "outline"}>
      {t(status === "active" ? "已启用" : "已停用")}
    </Badge>
  )
}

/**
 * Resolves a provider code to its catalog name.
 *
 * @param providers - The available provider catalog entries
 * @param value - The provider code to resolve
 * @returns The catalog name for the provider, or the original code when no matching provider exists
 */
function providerLabel(providers: ModelProviderCatalog[], value: string) {
  return (
    providers.find((provider) => provider.provider === value)?.name ?? value
  )
}

/**
 * Resolves a model type to its translated label.
 *
 * @param value - The model type value to translate
 * @param t - The translation function
 * @returns The translated model type label, or the original value when no translation is defined
 */
function modelTypeLabel(value: string, t: TFunction) {
  const labelKey = MODEL_TYPE_LABELS[value]
  return labelKey ? t(labelKey) : value
}

/**
 * Determines the display-order index for a provider.
 *
 * @param provider - The provider identifier to locate
 * @returns The provider's configured index, or the length of the display-order list when the provider is not configured
 */
function providerDisplayIndex(provider: string) {
  const index = PROVIDER_DISPLAY_ORDER.indexOf(provider)
  return index === -1 ? PROVIDER_DISPLAY_ORDER.length : index
}
