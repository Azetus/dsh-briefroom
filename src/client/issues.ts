// Demo issues are deliberately separate from the future publication store.
export type Cover = 'moon' | 'chip' | 'marsh' | 'city' | 'books' | 'peaks'
export interface Story {
  id: string
  eventId?: string
  topic: string
  title: string
  label: string
  intro: string
  chat: {
    linkIn?: string
    opener: string
    follow: string
    details: string[]
  }
  paragraphs: string[]
  note?: string
  cover: Cover
  sources: { title: string; publisher: string; href?: string; restricted?: boolean }[]
  questions: [string, string]
  link?: { id: string; label: string }
  update?: string
  correction?: string
}

export interface Issue {
  id: string
  edition: string
  date: string
  day: string
  greeting?: string
  minutes: number
  stories: Story[]
}

const atlas = { title: '由社区共同编辑的地图', publisher: 'OpenStreetMap', href: 'https://www.openstreetmap.org/about' }
const registry = { title: '本地推理工具与示例', publisher: 'llama.cpp', href: 'https://github.com/ggml-org/llama.cpp' }

export const issues: Issue[] = [
  {
    id: '1227-am', edition: '晨报', date: '12 月 27 日', day: '星期日', greeting: '早上好', minutes: 3,
    stories: [
      {
        id: 'far-side', topic: '太空', cover: 'moon', label: '月背望远镜',
        title: '为什么要把望远镜放到月球背面？',
        chat: {
          linkIn: '先带你去月球背面。🌘',
          opener: '你能想象吗？有人想把一整座环形山变成望远镜。',
          follow: 'NASA 资助过这项研究。科学家想用这口天然的“大碗”，听听第一批恒星亮起来之前，氢发出的微弱信号。',
          details: [
            '偏偏有些信号到了地球，就被头顶的电离层挡住了。你在地面上把天线造得再大，也接收不到。',
            '月球背面还有个好处。地球上各种设备发出的无线电信号，得先过月球这道屏障，干扰就小多了。',
            '至于怎么造，研究者想让机器人沿着坑壁铺开金属丝网。环形山天然就像一口碗，刚好能架起反射面。',
          ],
        },
        intro: '如果想听见宇宙最早的回声，得先找个足够安静的地方。有人看中了月球背面的一座环形山，想把整座山变成一副天线。',
        paragraphs: [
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
        id: 'local-lab', topic: '科技', cover: 'chip', label: '本地模型',
        title: '同一块显卡，这个小模型为什么越聊越慢？',
        chat: {
          linkIn: '从月球回来，看看昨晚那台电脑。',
          opener: '第一轮几秒就回，聊到第十轮就开始卡了。',
          follow: '还记得昨晚缺的那项测试吗？这回小组把对话长度和显存占用画在了一起。聊得越久，剩下的空间越少。',
          details: [
            '模型刚装进去时，显存还有富余。可你每多聊几句，对话缓存也会跟着长，占掉一部分余量。',
            '先别把卡顿全算在缓存头上。两次测试设的上下文上限不一样，小组正在用同一套设置重新跑。',
            '小组晒出的是长对话的记录图。原始对话没公开，所以我们只能看出趋势，还没法逐轮核对数据。',
          ],
        },
        intro: '昨晚提到的开源模型有新进展了。测试小组公开了长对话记录，首轮回答很快，聊到第十轮却开始卡顿。',
        paragraphs: [
          '样刊中的团队把对话长度和显存占用放在了同一张图里。加载模型时还有余量，随着对话变长，缓存也在增长。看起来能装进显存，不代表长对话时仍然流畅。',
          '还有一个容易忽略的变量。两轮测试用了不同的上下文上限，团队正重新跑一组设置相同的对照。'
        ],
        note: '要给自己的机器选模型，我会先看长文首字延迟、生成速度和峰值显存，再看单轮成绩。',
        update: '后续', link: { id: 'first-bench', label: '回看昨晚的首轮测试' },
        sources: [registry, { title: '样刊模拟的长对话记录，未公开', publisher: '测试小组', restricted: true }],
        questions: ['16 GB 显存够用吗？', '如何设计公平的对照？']
      },
      {
        id: 'night-route', topic: '自然', cover: 'marsh', label: '候鸟夜航',
        title: '天黑之后，谁在数那些飞过城市的鸟？',
        chat: {
          linkIn: '接下来这段记录，得用耳朵听。',
          opener: '录了一整夜的风，等来几秒钟鸟叫。🎧',
          follow: '一个观鸟小组把录音机放上了屋顶。趁你睡着的时候，有些候鸟正从城市上空经过。',
          details: [
            '怎么从一夜的风声里找到那几秒？他们先把声音画成频谱图，圈出可疑的片段，再请熟悉鸟鸣的人听一遍。',
            '假如听见三声，头顶飞过去的可能只有一只鸟。也可能还有一群同伴，一路上都没吭声。',
          ],
        },
        intro: '一个观鸟小组把录音机放到了屋顶。天亮后，他们从一整夜的风声里，挑出了几秒钟很轻的呼叫声。',
        paragraphs: ['许多候鸟在夜间迁徙，飞过头顶时偶尔会发出短促的声音。小组把录音画成频谱图，再把可疑的片段交给熟悉鸟鸣的人复核。', '只有部分鸟会出声，同一只鸟也可能叫上好几次。录音能留下迁徙经过的线索，却很难直接换算成迁徙数量。'],
        note: '如果下次有人告诉你昨晚有一万只鸟经过，可以先问一句，他们数的是声音、鸟，还是雷达上的回波？',
        sources: [{ title: '夜间迁徙监测与迁徙地图', publisher: 'BirdCast', href: 'https://birdcast.info/' }],
        questions: ['如何辨认夜间鸟鸣？', '灯光会影响迁徙吗？']
      },
      {
        id: 'summer-map', topic: '城市', cover: 'city', label: '树荫地图',
        title: '一张会跟着太阳移动的地图，能帮行人少晒多少太阳？',
        chat: {
          linkIn: '天亮了，从屋顶回到街上。',
          opener: '早上走过的林荫路，下午可能全程暴晒。',
          follow: '要是导航能按出门时间，帮你挑条有树荫的路呢？一群街区志愿者带着地图，自己去走了两趟。',
          details: [
            '上午走一次，下午再走一次。每到一个路口，他们都会记下，树影这时落在人行道的哪一段。',
            '你可能会想，冬天还准吗？这正是地图缺的那一块。季节变了，或是路边多了施工围挡，阴影都可能挪地方。',
            '他们打算把不同时间拍下的街景并排放。下次出门前，你就能看见这条路线是根据哪一次观察推荐的。',
          ],
        },
        intro: '最短的路和最凉快的路，可能只隔着一个街口。街区志愿者试着把不同时间的人行道树荫标到地图上。',
        paragraphs: ['他们在上午和下午各走了一次相同路线，记下哪些树冠和建筑能遮住人行道。上午最舒服的一段路，到了下午可能完全暴露在阳光下。', '地图还缺少季节变化和施工围挡的记录。志愿者准备把不同时间的街景并排展示，让人知道推荐路线依据的是哪一次观察。'],
        note: '我想试试把这张图和无障碍路线叠在一起。多走两百米是否值得，往往还要看路口有没有台阶。',
        sources: [atlas], questions: ['阴影随季节怎么变？', '怎么记录无障碍路线？']
      }
    ]
  },
  {
    id: '1226-pm', edition: '晚报', date: '12 月 26 日', day: '星期六', greeting: '晚上好', minutes: 2,
    stories: [
      {
        id: 'first-bench', topic: '科技', cover: 'chip', label: '首轮测试',
        title: '这个开源模型，能在家里的电脑上跑起来吗？',
        chat: {
          linkIn: '今晚先聊聊家里那台电脑。',
          opener: '新模型装好了，几秒钟就给了第一个回答。',
          follow: '听起来挺快吧？我翻了翻这份样刊里的模拟测试，发现最想看的那个数字，表格里还没填。',
          details: [
            '小组用同一块显卡，问了三道短问题。他们记下了加载模型那一刻，显存用了多少。',
            '可要是接着聊上十轮呢？模型权重、运行时和对话缓存都要用显存。整段对话里占用最高的那一刻，还得等他们补测。',
          ],
        },
        intro: '有人把刚发布的模型装进了一台普通台式机。第一轮回答只花了几秒钟，不过这份测试还少了一个关键数字。',
        paragraphs: ['这组模拟测试用了同一块显卡和三道短问题，记录了加载时的显存占用。团队暂时没有给出长对话期间的峰值。', '权重、运行时和对话缓存都要占据空间。下一次更新，我会留意他们是否给出完整记录。'],
        note: '先别急着换显卡，长对话的结果更接近你平时真正会用到的场景。',
        sources: [registry, { title: '模型目录和可用版本', publisher: 'Ollama', href: 'https://ollama.com/library' }],
        link: { id: 'local-lab', label: '查看次日晨报的进展' },
        questions: ['量化会影响哪些能力？', '本地运行要准备什么？']
      },
      {
        id: 'library', topic: '文化', cover: 'books', label: '夜间书房',
        title: '当图书馆把闭馆时间推迟两小时',
        chat: {
          linkIn: '想带着电脑出门坐坐？',
          opener: '有人刚下班，就赶来图书馆上晚自习。',
          follow: '自习室多开了两小时。馆员在入口放了块小黑板，问大家最需要什么。猜猜哪两样东西呼声最高？',
          details: [
            '一个安静的座位，和一个能给电脑充电的插座。还有人想要一盏能自己调亮度的台灯。💡',
            '打算下班去还书的话，留意一下时间。这次只有一层阅览区延长开放，借还书照旧按原来的时间办。',
          ],
        },
        intro: '自习室的最后一班读者里，多了不少刚下班的人。馆员在入口放了一块小黑板，问大家最需要什么。',
        paragraphs: ['留言里提得最多的是安静的座位和插座，也有人希望多留一盏可以调亮度的台灯。试点只开放一层，馆藏借还沿用原来的时段。'],
        note: '有时候，一座城市的公共空间到底够不够用，要等到下班后才看得清楚。',
        correction: '早先的样稿写成了“全馆延时”。现已更正，仅一层阅览区延长开放，借还服务时间不变。',
        sources: [{ publisher: '样刊编辑部', title: '模拟试点记录，已更正' }],
        questions: ['哪些服务延时了？', '如何衡量试点效果？']
      },
      {
        id: 'ice', topic: '科学', cover: 'peaks', label: '冰川测绘',
        title: '几十年前的一张登山照，还能拿来测量冰川吗？',
        chat: {
          linkIn: '最后，翻一张老照片。',
          opener: '这张冰川照里，最值得找的居然是石头。',
          follow: '要看看几十年间冰川退了多远，得先回到当年拍照的地方。麻烦在于，老照片上往往没写坐标。',
          details: [
            '先找块没挪过的岩石，再看看远处的山脊。挪动相机，直到两者在画面里的位置都和老照片对得上。',
            '把新旧两张照片放到一起，就能比一比冰舌的边缘在哪儿。要算出差了多少米，还得借助当地的地形数据。',
            '还有个容易看走眼的地方。两次上山赶上了不同季节，积雪就可能盖住冰川边缘，得先排除这层影响。',
          ],
        },
        intro: '在同一块岩石旁，架起相机，重新对齐山峰。两张照片之间的距离，可能就是一条冰川退去的距离。',
        paragraphs: ['老照片通常缺少精确的拍摄坐标。测绘小组先用没有移动的山脊和岩石找回视角，再把冰舌边缘标出来。', '要把照片上的差异变成米，还需要地形数据。积雪和季节也会影响边界判断。'],
        note: '下次在山上拍照，可以留一点前景。也许几十年后，一块不起眼的石头就成了别人寻找机位的路标。',
        sources: [{ title: '全球冰川监测资料', publisher: 'WGMS', href: 'https://wgms.ch/' }],
        questions: ['怎样找回原来的机位？', '如何排除季节影响？']
      }
    ]
  }
]
