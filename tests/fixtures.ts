import type { Issue, Story } from '../src/client/issues.ts'

function story(id: string): Story {
  return {
    id, topic:'科学', title:'观测报告 ' + id, intro:'望远镜完成调试。', details:['首批数据已公开。'],
    sources:[{ publisher:'天文台', title:'公告 ' + id, href:'https://news.example.org/' + id }],
    questions:['何时开始观测？','谁承担建造成本？'],
  }
}

export const issues: Issue[] = [
  { id:'morning', edition:'晨报', date:'12 月 27 日', day:'星期日', minutes:2,
    stories:[story('moon'), story('mars'), story('sun')] },
  { id:'evening', edition:'晚报', date:'12 月 26 日', day:'星期六', minutes:1,
    stories:[story('earth')] },
]
