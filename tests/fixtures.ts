import assert from 'node:assert/strict'
import type { Issue } from '../src/client/issues.ts'
import type { Coverage } from '../src/shared.ts'

export function assertWindows(prompt:string, ...expected:Pick<Coverage,'from'|'through'|'timeZone'>[]) {
  const prefix='Coverage windows: '
  const lines=prompt.split('\n').filter(line=>line.startsWith(prefix))
  assert.equal(lines.length,1)
  assert.deepEqual(JSON.parse(lines[0].slice(prefix.length)),expected.map(({from,through,timeZone})=>({from,through,timeZone})))
}

const atlas = { title: '由社区共同编辑的地图', publisher: 'OpenStreetMap', href: 'https://www.openstreetmap.org/about' }
const registry = { title: '本地推理工具与示例', publisher: 'llama.cpp', href: 'https://github.com/ggml-org/llama.cpp' }

export const issues: Issue[] = [
  {
    id: '1227-am', edition: '晨报', date: '12 月 27 日', day: '星期日', greeting: '早上好', minutes: 3,
    stories: [
      {
        id: 'far-side', topic: '太空', label: '月背望远镜',
        title: '为什么要把望远镜放到月球背面？',
        linkIn: '先带你去月球背面。🌘',
        intro: '如果想听见宇宙最早的回声，得先找个足够安静的地方。有人看中了月球背面的一座环形山，想把整座山变成一副天线。',
        details: [
          '在地球上，电离层会挡住一部分长波射电信号。即使用再大的天线，也接收不到这些频段。到了月球背面，月球本身还能帮我们挡住来自地球的无线电干扰。',
          'NASA 资助研究过这样一个构想。机器人沿着环形山的内壁铺开金属丝网，借助天然的碗形地貌架起反射面。研究者想找的是第一批恒星点亮宇宙之前，氢留下的微弱信号。'
        ],
        note: '别急着把它当成发射预告。最有意思的是工程思路，先找到合适的地形，再决定哪些东西值得从地球带过去。',
        sources: [
          { title: '月球背面环形山射电望远镜概念', publisher: 'NASA', href: 'https://www.nasa.gov/general/lunar-crater-radio-telescope-lcrt-on-the-far-side-of-the-moon/' },
          { title: 'LCRT 第二阶段研究报告', publisher: 'NASA 技术报告库', href: 'https://ntrs.nasa.gov/citations/20250001334' },
        ],
        questions: ['为什么地球上听不到？', '机器人怎么铺开天线？']
      },
      {
        id: 'local-lab', topic: '科技', label: '本地模型',
        title: '同一块显卡，这个小模型为什么越聊越慢？',
        linkIn: '从月球回来，看看昨晚那台电脑。',
        intro: '昨晚提到的开源模型有新进展了。测试小组公开了长对话记录，首轮回答很快，聊到第十轮却开始卡顿。',
        details: [
          '样刊中的团队把对话长度和显存占用放在了同一张图里。加载模型时还有余量，随着对话变长，缓存也在增长。看起来能装进显存，不代表长对话时仍然流畅。',
          '还有一个容易忽略的变量。两轮测试用了不同的上下文上限，团队正重新跑一组设置相同的对照。'
        ],
        note: '要给自己的机器选模型，我会先看长文首字延迟、生成速度和峰值显存，再看单轮成绩。',
        previousId: 'first-bench',
        sources: [registry, { title: '样刊模拟的长对话记录，未公开', publisher: '测试小组', restricted: true }],
        questions: ['16 GB 显存够用吗？', '如何设计公平的对照？']
      },
      {
        id: 'night-route', topic: '自然', label: '候鸟夜航',
        title: '天黑之后，谁在数那些飞过城市的鸟？',
        linkIn: '接下来这段记录，得用耳朵听。',
        intro: '一个观鸟小组把录音机放到了屋顶。天亮后，他们从一整夜的风声里，挑出了几秒钟很轻的呼叫声。',
        details: ['许多候鸟在夜间迁徙，飞过头顶时偶尔会发出短促的声音。小组把录音画成频谱图，再把可疑的片段交给熟悉鸟鸣的人复核。', '只有部分鸟会出声，同一只鸟也可能叫上好几次。录音能留下迁徙经过的线索，却很难直接换算成迁徙数量。'],
        note: '如果下次有人告诉你昨晚有一万只鸟经过，可以先问一句，他们数的是声音、鸟，还是雷达上的回波？',
        sources: [{ title: '夜间迁徙监测与迁徙地图', publisher: 'BirdCast', href: 'https://birdcast.info/' }],
        questions: ['如何辨认夜间鸟鸣？', '灯光会影响迁徙吗？']
      },
      {
        id: 'summer-map', topic: '城市', label: '树荫地图',
        title: '一张会跟着太阳移动的地图，能帮行人少晒多少太阳？',
        linkIn: '天亮了，从屋顶回到街上。',
        intro: '最短的路和最凉快的路，可能只隔着一个街口。街区志愿者试着把不同时间的人行道树荫标到地图上。',
        details: ['他们在上午和下午各走了一次相同路线，记下哪些树冠和建筑能遮住人行道。上午最舒服的一段路，到了下午可能完全暴露在阳光下。', '地图还缺少季节变化和施工围挡的记录。志愿者准备把不同时间的街景并排展示，让人知道推荐路线依据的是哪一次观察。'],
        note: '我想试试把这张图和无障碍路线叠在一起。多走两百米是否值得，往往还要看路口有没有台阶。',
        sources: [atlas], questions: ['阴影随季节怎么变？', '怎么记录无障碍路线？']
      }
    ]
  },
  {
    id: '1226-pm', edition: '晚报', date: '12 月 26 日', day: '星期六', greeting: '晚上好', minutes: 2,
    stories: [
      {
        id: 'first-bench', topic: '科技', label: '首轮测试',
        title: '这个开源模型，能在家里的电脑上跑起来吗？',
        linkIn: '今晚先聊聊家里那台电脑。',
        intro: '有人把刚发布的模型装进了一台普通台式机。第一轮回答只花了几秒钟，不过这份测试还少了一个关键数字。',
        details: ['这组模拟测试用了同一块显卡和三道短问题，记录了加载时的显存占用。团队暂时没有给出长对话期间的峰值。', '权重、运行时和对话缓存都要占据空间。下一次更新，我会留意他们是否给出完整记录。'],
        note: '先别急着换显卡，长对话的结果更接近你平时真正会用到的场景。',
        sources: [registry, { title: '模型目录和可用版本', publisher: 'Ollama', href: 'https://ollama.com/library' }],
        questions: ['量化会影响哪些能力？', '本地运行要准备什么？']
      },
      {
        id: 'library', topic: '文化', label: '夜间书房',
        title: '当图书馆把闭馆时间推迟两小时',
        linkIn: '想带着电脑出门坐坐？',
        intro: '自习室的最后一班读者里，多了不少刚下班的人。馆员在入口放了一块小黑板，问大家最需要什么。',
        details: ['留言里提得最多的是安静的座位和插座，也有人希望多留一盏可以调亮度的台灯。试点只开放一层，馆藏借还沿用原来的时段。'],
        note: '有时候，一座城市的公共空间到底够不够用，要等到下班后才看得清楚。',
        correction: '早先的样稿写成了“全馆延时”。现已更正，仅一层阅览区延长开放，借还服务时间不变。',
        sources: [{ publisher: '样刊编辑部', title: '模拟试点记录，已更正' }],
        questions: ['哪些服务延时了？', '如何衡量试点效果？']
      },
      {
        id: 'ice', topic: '科学', label: '冰川测绘',
        title: '几十年前的一张登山照，还能拿来测量冰川吗？',
        linkIn: '最后，翻一张老照片。',
        intro: '在同一块岩石旁，架起相机，重新对齐山峰。两张照片之间的距离，可能就是一条冰川退去的距离。',
        details: ['老照片通常缺少精确的拍摄坐标。测绘小组先用没有移动的山脊和岩石找回视角，再把冰舌边缘标出来。', '要把照片上的差异变成米，还需要地形数据。积雪和季节也会影响边界判断。'],
        note: '下次在山上拍照，可以留一点前景。也许几十年后，一块不起眼的石头就成了别人寻找机位的路标。',
        sources: [{ title: '全球冰川监测资料', publisher: 'WGMS', href: 'https://wgms.ch/' }],
        questions: ['怎样找回原来的机位？', '如何排除季节影响？']
      }
    ]
  }
]
