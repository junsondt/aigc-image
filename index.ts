import { defineClawPlugin } from '@claw-company/plugin-sdk';
import { defaultModel, generate, list, registerJobTools, registerModelTool, text, type PluginKind } from './lib/jobs';

const KIND: PluginKind = { prefix: 'aimg', noun: '图片', outputType: 'IMAGE' };

export default defineClawPlugin({
  id: 'aigc-image',
  register(api) {
    api.registerTool({
      name: 'aimg_generate',
      alias: '生成图片',
      summary: '用文字生成图片，或者按要求修改已有图片',
      dangerLevel: 'safe',
      description:
        '用 AI 生成图片，或者按文字要求修改用户上传的图片，返回图片在工作区里的路径。用户要画图、配图、做海报或封面、改图、换背景时调用。每次都会收费，会先报价并请用户确认，不要另外再问一遍价格。返回“还在生成”时改用 aimg_result，不要再次调用。',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            minLength: 1,
            maxLength: 15000,
            description: '画面描述：主体、场景、构图、风格、光线。画面里要出现的文字用引号原样写出。改图时写清改哪里、保留哪里，多张参考图用 <image1>、<image2> 指代',
          },
          images: {
            type: 'array',
            items: { type: 'string' },
            maxItems: 10,
            description: '参考图在工作区里的完整路径，例如 files/uploads/a.png。改图时必须传，不能用网址',
          },
          ratio: { type: 'string', description: '画面比例，例如 16:9、9:16、1:1、3:4，不传则用 16:9' },
          resolution: { type: 'string', description: '清晰度，例如 720p、1080p、2k，不传则用模型的默认值' },
          count: { type: 'integer', minimum: 1, maximum: 4, description: '生成几张，费用按张数算，不传则 1 张' },
          model: { type: 'string', description: '模型标识，从 aimg_models 取得。用户没有指定时不要传' },
          optimize: { type: 'boolean', description: '用户只给了很短的想法、又没有要求原样使用时传 true，会自动扩写提示词' },
        },
        required: ['prompt'],
      },
      execute(_toolCallId, args) {
        return generate(api, KIND, {
          model: text(args.model) ?? defaultModel(api, 'qwen-image-2.1'),
          prompt: String(args.prompt),
          images: list(args.images),
          ratio: text(args.ratio),
          resolution: text(args.resolution),
          count: Number(args.count) || 1,
          optimize: args.optimize === true,
        });
      },
    });
    registerModelTool(api, KIND);
    registerJobTools(api, KIND);
  },
});
