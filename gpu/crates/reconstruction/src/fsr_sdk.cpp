// Use the SDK declarations directly. Neither the loader nor the provider is
// linked into portable builds. All Vulkan objects are borrowed from wgpu.
#include <cfloat>
#include <memory>
#include <new>
#include <api/include/ffx_api_loader.h>
#include <api/include/vk/ffx_api_vk.h>
#include <upscalers/include/ffx_upscale.h>

static_assert(FFX_UPSCALER_VERSION >= FFX_UPSCALER_MAKE_VERSION(4, 1, 2),
              "FSR SDK 2.4 or newer is required");

struct FsrView {
    HMODULE loader{};
    ffxFunctions api{};
    ffxContext context{};
    ffxCreateBackendVKDesc backend{};
    ffxCreateContextDescUpscaleVersion version{};
    ffxCreateContextDescUpscale effect{};

    ~FsrView() {
        if (context) api.DestroyContext(&context, nullptr);
        if (loader) FreeLibrary(loader);
    }
};

extern "C" void threert_fsr_destroy(FsrView* view) {
    delete view;
}

extern "C" uint32_t threert_fsr_create(const wchar_t* path, VkDevice device, VkPhysicalDevice physical,
                                       PFN_vkGetDeviceProcAddr lookup, uint32_t width, uint32_t height,
                                       FsrView** result, const char** provider) {
    std::unique_ptr<FsrView> view(new (std::nothrow) FsrView{});
    if (!view) return FFX_API_RETURN_ERROR_MEMORY;
    view->loader = LoadLibraryExW(path, nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!view->loader) return FFX_API_RETURN_NO_PROVIDER;
    auto& api = view->api;
    ffxLoadFunctions(&api, view->loader);
    if (!api.CreateContext || !api.DestroyContext || !api.Query || !api.Dispatch)
        return FFX_API_RETURN_NO_PROVIDER;

    // The SDK selects the supported provider on this exact device. Preserve
    // the chained creation descriptors for the lifetime of the context.
    view->backend.header.type = FFX_API_CREATE_CONTEXT_DESC_TYPE_BACKEND_VK;
    view->backend.deviceContext = {device, physical, lookup};
    view->version.header = {FFX_API_CREATE_CONTEXT_DESC_TYPE_UPSCALE_VERSION, &view->backend.header};
    view->version.version = FFX_UPSCALER_VERSION;
    auto& effect = view->effect;
    effect.header = {FFX_API_CREATE_CONTEXT_DESC_TYPE_UPSCALE, &view->version.header};
    effect.maxRenderSize = effect.maxUpscaleSize = {width, height};
    effect.flags = FFX_UPSCALE_ENABLE_HIGH_DYNAMIC_RANGE | FFX_UPSCALE_ENABLE_AUTO_EXPOSURE |
                   FFX_UPSCALE_ENABLE_DEPTH_INVERTED | FFX_UPSCALE_ENABLE_DEPTH_INFINITE |
                   FFX_UPSCALE_ENABLE_DYNAMIC_RESOLUTION;
    auto code = api.CreateContext(&view->context, &effect.header, nullptr);
    if (code != FFX_API_RETURN_OK) return code;

    ffxQueryGetProviderVersion query{};
    query.header.type = FFX_API_QUERY_DESC_TYPE_GET_PROVIDER_VERSION;
    code = api.Query(&view->context, &query.header);
    if (code != FFX_API_RETURN_OK) return code;
    if (!query.versionName) return FFX_API_RETURN_NO_PROVIDER;
    *provider = query.versionName;
    *result = view.release();
    return FFX_API_RETURN_OK;
}

static FfxApiResource image(VkImage handle, VkFormat format, FfxApiDimensions2D size, bool output = false) {
    VkImageCreateInfo desc{};
    desc.imageType = VK_IMAGE_TYPE_2D;
    desc.format = format;
    desc.extent = {size.width, size.height, 1};
    desc.mipLevels = desc.arrayLayers = 1;
    desc.samples = VK_SAMPLE_COUNT_1_BIT;
    desc.usage = output ? VK_IMAGE_USAGE_STORAGE_BIT : VK_IMAGE_USAGE_SAMPLED_BIT;
    return ffxApiGetResourceVK(handle, ffxApiGetImageResourceDescriptionVK(handle, desc, 0),
        output ? FFX_API_RESOURCE_STATE_UNORDERED_ACCESS : FFX_API_RESOURCE_STATE_COMPUTE_READ);
}

extern "C" uint32_t threert_fsr_dispatch(FsrView* view, VkCommandBuffer commands, const VkImage* images,
                                         uint32_t width, uint32_t height, float dx, float dy, float fov,
                                         float elapsed_ms, bool reset) {
    ffxDispatchDescUpscale pass{};
    pass.header.type = FFX_API_DISPATCH_DESC_TYPE_UPSCALE;
    pass.commandList = commands;
    pass.renderSize = {width, height};
    pass.upscaleSize = view->effect.maxUpscaleSize;
    pass.color = image(images[0], VK_FORMAT_R16G16B16A16_SFLOAT, pass.renderSize);
    pass.depth = image(images[1], VK_FORMAT_R32_SFLOAT, pass.renderSize);
    pass.motionVectors = image(images[2], VK_FORMAT_R16G16_SFLOAT, pass.renderSize);
    // History rejection is not transparency coverage. Leave optional masks
    // unset until actual material reactivity is available.
    pass.output = image(images[3], VK_FORMAT_R16G16B16A16_SFLOAT, pass.upscaleSize, true);
    pass.motionVectorScale = {1.0f, 1.0f};
    pass.jitterOffset = {dx, dy};
    pass.preExposure = 1.0f;
    pass.frameTimeDelta = elapsed_ms;
    pass.reset = reset;
    // pack.wgsl provides reverse infinite depth with a 1 cm near plane.
    pass.cameraNear = FLT_MAX;
    pass.cameraFar = 0.01f;
    pass.cameraFovAngleVertical = fov;
    pass.viewSpaceToMetersFactor = 1.0f;
    return view->api.Dispatch(&view->context, &pass.header);
}
